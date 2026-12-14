// ==UserScript==
// @name         B站个人分段进度条 (Personal Video Segments)
// @namespace    https://github.com/Noctyn/bilibili-personal-segments
// @homepageURL  https://github.com/Noctyn/bilibili-personal-segments
// @supportURL   https://github.com/Noctyn/bilibili-personal-segments/issues
// @updateURL    https://raw.githubusercontent.com/Noctyn/bilibili-personal-segments/main/bilibili-personal-segments.user.js
// @downloadURL  https://raw.githubusercontent.com/Noctyn/bilibili-personal-segments/main/bilibili-personal-segments.user.js
// @version      1.2.0
// @description  1:1 还原 B 站官方分段章节样式，为单个视频上传/管理个人 JSON 分段进度条，支持导出/二次编辑视频自带官方分段、悬浮预览标题、左下角悬浮章节菜单、右侧栏「章节」卡片及多P独立存储
// @author       Noctyn
// @license      MIT
// @match        https://www.bilibili.com/video/*
// @match        https://www.bilibili.com/list/*
// @match        https://www.bilibili.com/bangumi/play/*
// @match        https://www.bilibili.com/cheese/play/*
// @icon         https://raw.githubusercontent.com/Noctyn/bilibili-personal-segments/main/assets/logo.svg
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.listValues
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        window.onurlchange
// @run-at       document-idle
// @noframes
// ==/UserScript==

(async () => {
    'use strict';

    // =========================================================================
    // Configuration & Constants (User-customizable selectors & defaults)
    // =========================================================================
    const CONFIG = {
        STORAGE_PREFIX: 'bps_video_v1:',
        SEGMENT_GAP_PERCENT: 0.3, // Matches official Bilibili 0.3% segment gap
        MAX_TOTAL_GAP_PERCENT: 24, // Prevents gaps from crowding out bars when >80 segments
        MIN_GAP_FILL_SECONDS: 0.5,
        HEARTBEAT_MS: 1200,
        TOAST_DURATION_MS: 2600,
        HOVER_CLOSE_DELAY_MS: 120,
        SELECTORS: {
            playerContainer: '.bpx-player-container',
            videoWrap: '.bpx-player-video-wrap',
            progressWrap: '.bpx-player-progress-wrap',
            progressBar: '.bpx-player-progress',
            progressPopup: '.bpx-player-progress-popup',
            shadowArea: '.bpx-player-shadow-progress-area',
            ctrlBottomLeft: '.bpx-player-control-bottom-left',
            ctrlBottomRight: '.bpx-player-control-bottom-right',
            ctrlDuration: '.bpx-player-ctrl-time-duration',
            sidebarMount: '#danmukuBox .bpx-docker-minor',
            sidebarFallback: '#danmukuBox, .right-container-inner'
        }
    };

    // Official Bilibili SVG paths captured from live player
    const OFFICIAL_SVGS = {
        viewpointChevronRight: 'm9.188 7.999-3.359 3.359a.75.75 0 1 0 1.061 1.061l3.889-3.889a.75.75 0 0 0 0-1.061L6.89 3.58a.75.75 0 1 0-1.061 1.061l3.359 3.358z',
        sidebarClose: 'm8 6.939 3.182-3.182a.75.75 0 1 1 1.061 1.061L9.061 8l3.182 3.182a.75.75 0 1 1-1.061 1.061L8 9.061l-3.182 3.182a.75.75 0 1 1-1.061-1.061L6.939 8 3.757 4.818a.75.75 0 1 1 1.061-1.061L8 6.939z'
    };

    // =========================================================================
    // Storage Layer (GM.* async API with safe error handling)
    // =========================================================================
    const Storage = {
        async get(key, defaultValue = null) {
            try {
                return await GM.getValue(key, defaultValue);
            } catch (err) {
                console.error('[BPS] Storage.get failed:', err);
                return defaultValue;
            }
        },
        async set(key, value) {
            try {
                await GM.setValue(key, value);
                return true;
            } catch (err) {
                console.error('[BPS] Storage.set failed:', err);
                return false;
            }
        },
        async remove(key) {
            try {
                await GM.deleteValue(key);
                return true;
            } catch (err) {
                console.error('[BPS] Storage.remove failed:', err);
                return false;
            }
        },
        async listVideoKeys() {
            try {
                const keys = await GM.listValues();
                return keys.filter((k) => typeof k === 'string' && k.startsWith(CONFIG.STORAGE_PREFIX));
            } catch (err) {
                console.error('[BPS] Storage.listVideoKeys failed:', err);
                return [];
            }
        },
        makeVideoStorageKey(videoId) {
            return `${CONFIG.STORAGE_PREFIX}${videoId}`;
        },
        async getVideoRecord(videoId) {
            if (!videoId) return null;
            return this.get(this.makeVideoStorageKey(videoId), null);
        },
        async saveVideoRecord(videoId, record) {
            if (!videoId) return false;
            return this.set(this.makeVideoStorageKey(videoId), record);
        },
        async deleteVideoRecord(videoId) {
            if (!videoId) return false;
            return this.remove(this.makeVideoStorageKey(videoId));
        },
        async getAllVideoRecords() {
            const keys = await this.listVideoKeys();
            const entries = await Promise.all(
                keys.map(async (k) => {
                    const data = await this.get(k, null);
                    return data ? { storageKey: k, videoKey: k.slice(CONFIG.STORAGE_PREFIX.length), data } : null;
                })
            );
            return entries
                .filter(Boolean)
                .sort((a, b) => (b.data.updatedAt || 0) - (a.data.updatedAt || 0));
        }
    };

    // =========================================================================
    // Time & Validation Utilities
    // =========================================================================
    const SAFE_COLOR_RE = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\)|hsla?\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(\s*,\s*(0|1|0?\.\d+))?\s*\))$/;

    function sanitizeColor(value) {
        if (typeof value !== 'string') return '';
        const trimmed = value.trim();
        return SAFE_COLOR_RE.test(trimmed) ? trimmed : '';
    }

    function sanitizeImageUrl(value) {
        if (typeof value !== 'string') return '';
        let trimmed = value.trim();
        if (!trimmed) return '';
        // Upgrade official Bilibili chapter thumbnail http:// to https://
        if (/^http:\/\/[a-z0-9.-]+\.hdslb\.com\//i.test(trimmed)) {
            trimmed = 'https://' + trimmed.slice(7);
        }
        if (trimmed.startsWith('//')) {
            trimmed = 'https:' + trimmed;
        }
        try {
            const u = new URL(trimmed);
            return u.protocol === 'https:' ? u.href : '';
        } catch {
            return '';
        }
    }

    function parseTimeToSeconds(raw) {
        if (typeof raw === 'number') {
            return Number.isFinite(raw) && raw >= 0 ? raw : null;
        }
        if (typeof raw !== 'string') return null;

        const str = raw.trim().replace(/：/g, ':');
        if (!str) return null;

        if (/^\d+(\.\d+)?s?$/i.test(str)) {
            const num = parseFloat(str);
            return Number.isFinite(num) && num >= 0 ? num : null;
        }

        const parts = str.split(':');
        if (parts.length === 2 || parts.length === 3) {
            const nums = parts.map((p) => (/^\d+(\.\d+)?$/.test(p.trim()) ? parseFloat(p.trim()) : NaN));
            if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
            if (parts.length === 2) {
                const [mm, ss] = nums;
                if (ss >= 60) return null;
                return mm * 60 + ss;
            }
            const [hh, mm, ss] = nums;
            if (mm >= 60 || ss >= 60) return null;
            return hh * 3600 + mm * 60 + ss;
        }

        return null;
    }

    function formatSeconds(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '00:00';
        const total = Math.floor(sec);
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    }

    // =========================================================================
    // Video Identity Detection (supports /video/BV, /list/*, /bangumi, /cheese)
    // =========================================================================
    function getVideoIdentity(urlStr = location.href) {
        let url;
        try {
            url = new URL(urlStr);
        } catch {
            return null;
        }
        const path = url.pathname;
        const params = url.searchParams;

        const bvPathMatch = path.match(/\/video\/(BV[0-9A-Za-z]+)/);
        if (bvPathMatch) {
            const bvid = bvPathMatch[1];
            const p = normalizePageNumber(params.get('p'));
            return {
                key: `${bvid}:p${p}`,
                bvid,
                page: p,
                label: p > 1 ? `${bvid} · P${p}` : bvid,
                canonicalUrl: p > 1
                    ? `https://www.bilibili.com/video/${bvid}/?p=${p}`
                    : `https://www.bilibili.com/video/${bvid}/`
            };
        }

        const avPathMatch = path.match(/\/video\/(av\d+)/i);
        if (avPathMatch) {
            const canonical = document.querySelector('link[rel="canonical"], meta[itemprop="url"]');
            const canonicalHref = canonical ? (canonical.getAttribute('href') || canonical.getAttribute('content') || '') : '';
            const canonicalBv = canonicalHref.match(/\/video\/(BV[0-9A-Za-z]+)/);
            const id = canonicalBv ? canonicalBv[1] : avPathMatch[1].toLowerCase();
            const p = normalizePageNumber(params.get('p'));
            return {
                key: `${id}:p${p}`,
                bvid: canonicalBv ? canonicalBv[1] : id,
                page: p,
                label: p > 1 ? `${id} · P${p}` : id,
                canonicalUrl: p > 1
                    ? `https://www.bilibili.com/video/${id}/?p=${p}`
                    : `https://www.bilibili.com/video/${id}/`
            };
        }

        if (path.startsWith('/list/')) {
            const bvid = params.get('bvid');
            if (bvid && /^BV[0-9A-Za-z]+$/.test(bvid)) {
                const p = normalizePageNumber(params.get('p'));
                return {
                    key: `${bvid}:p${p}`,
                    bvid,
                    page: p,
                    label: p > 1 ? `${bvid} · P${p}` : bvid,
                    canonicalUrl: p > 1
                        ? `https://www.bilibili.com/video/${bvid}/?p=${p}`
                        : `https://www.bilibili.com/video/${bvid}/`
                };
            }
        }

        const bangumiMatch = path.match(/\/(bangumi|cheese)\/play\/((?:ep|ss)\d+)/i);
        if (bangumiMatch) {
            const kind = bangumiMatch[1].toLowerCase();
            const epId = bangumiMatch[2].toLowerCase();
            return {
                key: `${kind}:${epId}`,
                bvid: epId,
                page: 1,
                label: `${kind === 'bangumi' ? '番剧' : '课堂'} · ${epId}`,
                canonicalUrl: `https://www.bilibili.com/${kind}/play/${epId}`
            };
        }

        return null;
    }

    function normalizePageNumber(rawP) {
        const parsed = parseInt(rawP, 10);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    }

    function getCurrentVideoTitle() {
        const elNode =
            document.querySelector('h1.video-title') ||
            document.querySelector('.video-title') ||
            document.querySelector('[class*="mediainfo_mediaTitle"]') ||
            document.querySelector('h1');
        if (elNode && elNode.textContent.trim()) {
            return elNode.textContent.trim();
        }
        return document.title.replace(/_哔哩哔哩_bilibili\s*$/, '').trim() || '未知视频';
    }

    // =========================================================================
    // JSON Parser & Timeline Normalization Engine
    // =========================================================================
    function extractRawSegmentList(parsed, currentIdentity) {
        const warnings = [];
        let list = null;
        let declaredBvid = null;

        if (Array.isArray(parsed)) {
            list = parsed;
        } else if (parsed && typeof parsed === 'object') {
            if (typeof parsed.bvid === 'string' && parsed.bvid.trim()) {
                declaredBvid = parsed.bvid.trim();
            }

            const candidateKeys = ['segments', 'chapters', 'view_points', 'viewPoints', 'points', 'items'];
            for (const key of candidateKeys) {
                if (Array.isArray(parsed[key])) {
                    list = parsed[key];
                    break;
                }
            }

            if (!list && parsed.data && typeof parsed.data === 'object') {
                for (const key of candidateKeys) {
                    if (Array.isArray(parsed.data[key])) {
                        list = parsed.data[key];
                        break;
                    }
                }
            }

            if (!list) {
                const mapObj = (parsed.videos && typeof parsed.videos === 'object' && !Array.isArray(parsed.videos))
                    ? parsed.videos
                    : parsed;
                const lookupKeys = currentIdentity
                    ? [currentIdentity.key, currentIdentity.bvid, `${currentIdentity.bvid}_p${currentIdentity.page}`]
                    : [];
                for (const lk of lookupKeys) {
                    const entry = mapObj[lk];
                    if (Array.isArray(entry)) {
                        list = entry;
                        warnings.push(`已从多视频 JSON 中自动匹配当前视频（${lk}）`);
                        break;
                    }
                    if (entry && typeof entry === 'object' && Array.isArray(entry.segments)) {
                        list = entry.segments;
                        warnings.push(`已从多视频备份中自动匹配当前视频（${lk}）`);
                        break;
                    }
                }
            }
        }

        if (!list) {
            return {
                ok: false,
                error: '未找到分段数组。请提供数组 [...]，或包含 segments / chapters / view_points 字段的对象。'
            };
        }

        if (declaredBvid && currentIdentity && declaredBvid !== currentIdentity.bvid) {
            warnings.push(`注意：JSON 中标注的 BV 号为 ${declaredBvid}，与当前视频 ${currentIdentity.bvid} 不同，仍可应用到当前视频。`);
        }

        return { ok: true, list, warnings };
    }

    function parseSegmentsJson(rawText, currentIdentity = null, videoDuration = 0) {
        if (typeof rawText !== 'string' || !rawText.trim()) {
            return { ok: false, error: 'JSON 内容为空，请上传或粘贴分段 JSON。' };
        }

        let parsed;
        try {
            parsed = JSON.parse(rawText);
        } catch (err) {
            return { ok: false, error: `JSON 语法错误：${err.message}` };
        }

        const extracted = extractRawSegmentList(parsed, currentIdentity);
        if (!extracted.ok) return extracted;

        const { list, warnings } = extracted;
        if (list.length === 0) {
            return { ok: false, error: '分段数组为空，请至少包含 1 个分段。' };
        }

        const normalized = [];
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (!item || typeof item !== 'object') {
                return { ok: false, error: `第 ${i + 1} 条分段不是有效的对象。` };
            }

            const rawFrom = item.from ?? item.start ?? item.startTime ?? item.start_time ?? item.time ?? item.at ?? item.t;
            if (rawFrom === undefined || rawFrom === null || rawFrom === '') {
                return { ok: false, error: `第 ${i + 1} 条分段缺少起始时间字段（支持 time / from / start）。` };
            }
            const fromSec = parseTimeToSeconds(rawFrom);
            if (fromSec === null) {
                return {
                    ok: false,
                    error: `第 ${i + 1} 条分段的起始时间格式无效：“${String(rawFrom)}”（支持秒数如 117 或 "01:57" / "01:02:30"）。`
                };
            }

            const rawTo = item.to ?? item.end ?? item.endTime ?? item.end_time;
            let toSec = null;
            if (rawTo !== undefined && rawTo !== null && rawTo !== '') {
                toSec = parseTimeToSeconds(rawTo);
                if (toSec === null) {
                    return {
                        ok: false,
                        error: `第 ${i + 1} 条分段的结束时间格式无效：“${String(rawTo)}”。`
                    };
                }
                if (toSec <= fromSec) {
                    return {
                        ok: false,
                        error: `第 ${i + 1} 条分段的结束时间（${formatSeconds(toSec)}）必须大于起始时间（${formatSeconds(fromSec)}）。`
                    };
                }
            }

            const rawTitle = item.title ?? item.content ?? item.name ?? item.label ?? item.text;
            const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
            if (!title) {
                return { ok: false, error: `第 ${i + 1} 条分段缺少标题字段（支持 title / content / name）。` };
            }

            const rawDesc = item.desc ?? item.description ?? item.note ?? '';
            const desc = typeof rawDesc === 'string' ? rawDesc.trim() : '';
            const color = sanitizeColor(item.color);
            const imgUrl = sanitizeImageUrl(item.imgUrl ?? item.img_url ?? item.cover ?? '');

            normalized.push({
                from: fromSec,
                to: toSec,
                title,
                desc,
                color,
                imgUrl,
                _order: i
            });
        }

        let wasUnsorted = false;
        for (let i = 1; i < normalized.length; i++) {
            if (normalized[i].from < normalized[i - 1].from) {
                wasUnsorted = true;
                break;
            }
        }
        normalized.sort((a, b) => (a.from !== b.from ? a.from - b.from : a._order - b._order));
        if (wasUnsorted) {
            warnings.push('分段未按时间顺序排列，已自动按起始时间排序。');
        }

        let hasDuplicateStart = false;
        let hasOverlap = false;
        for (let i = 0; i < normalized.length - 1; i++) {
            const cur = normalized[i];
            const next = normalized[i + 1];
            if (Math.abs(cur.from - next.from) < 0.05) {
                hasDuplicateStart = true;
            }
            if (cur.to !== null && cur.to > next.from) {
                hasOverlap = true;
            }
        }
        if (hasDuplicateStart) {
            warnings.push('检测到存在相同起始时间的分段，零长度分段将在渲染时自动忽略。');
        }
        if (hasOverlap) {
            warnings.push('检测到部分分段区间重叠，渲染时将自动截断衔接至下一分段起点。');
        }

        if (videoDuration > 0) {
            const outOfRange = normalized.filter((s) => s.from >= videoDuration);
            if (outOfRange.length > 0) {
                warnings.push(`有 ${outOfRange.length} 条分段的起始时间超出当前视频总时长（${formatSeconds(videoDuration)}），将在渲染时忽略。`);
            }
        }

        const cleanSegments = normalized.map(({ from, to, title, desc, color, imgUrl }) => {
            const seg = { from, title };
            if (to !== null) seg.to = to;
            if (desc) seg.desc = desc;
            if (color) seg.color = color;
            if (imgUrl) seg.imgUrl = imgUrl;
            return seg;
        });

        return { ok: true, segments: cleanSegments, warnings };
    }

    /**
     * Converts stored user segments into a complete [0, duration] visual track list
     * plus a resolved list of user chapters with concrete [from, to] bounds.
     * Geometry mirrors official Bilibili: gap = 0.3% per boundary, usable = 100 - gap*(N-1).
     */
    function buildTimelineTracks(segments, duration) {
        if (!Array.isArray(segments) || segments.length === 0 || !Number.isFinite(duration) || duration <= 0) {
            return { chapters: [], tracks: [], gapPercent: CONFIG.SEGMENT_GAP_PERCENT };
        }

        const sorted = [...segments]
            .filter((s) => Number.isFinite(s.from) && s.from >= 0 && s.from < duration)
            .sort((a, b) => a.from - b.from);

        if (sorted.length === 0) {
            return { chapters: [], tracks: [], gapPercent: CONFIG.SEGMENT_GAP_PERCENT };
        }

        const chapters = [];
        for (let i = 0; i < sorted.length; i++) {
            const seg = sorted[i];
            const next = sorted[i + 1];
            const from = Math.max(0, Math.min(duration, seg.from));
            let to;
            if (Number.isFinite(seg.to) && seg.to > from) {
                to = Math.min(duration, seg.to);
                if (next && to > next.from) {
                    to = Math.max(from, next.from);
                }
            } else {
                to = next ? Math.min(duration, next.from) : duration;
            }

            if (to - from <= 0.05) continue;

            chapters.push({
                index: chapters.length,
                from,
                to,
                title: seg.title,
                desc: seg.desc || '',
                color: sanitizeColor(seg.color),
                imgUrl: sanitizeImageUrl(seg.imgUrl)
            });
        }

        if (chapters.length === 0) {
            return { chapters: [], tracks: [], gapPercent: CONFIG.SEGMENT_GAP_PERCENT };
        }

        const tracks = [];
        let cursor = 0;

        for (const ch of chapters) {
            if (ch.from - cursor >= CONFIG.MIN_GAP_FILL_SECONDS) {
                tracks.push({
                    from: cursor,
                    to: ch.from,
                    title: '',
                    desc: '',
                    color: '',
                    imgUrl: '',
                    isFiller: true,
                    chapterIndex: -1
                });
            } else if (tracks.length > 0 && ch.from > cursor) {
                tracks[tracks.length - 1].to = ch.from;
            }

            tracks.push({
                from: ch.from,
                to: ch.to,
                title: ch.title,
                desc: ch.desc,
                color: ch.color,
                imgUrl: ch.imgUrl,
                isFiller: false,
                chapterIndex: ch.index
            });
            cursor = ch.to;
        }

        if (duration - cursor >= CONFIG.MIN_GAP_FILL_SECONDS) {
            tracks.push({
                from: cursor,
                to: duration,
                title: '',
                desc: '',
                color: '',
                imgUrl: '',
                isFiller: true,
                chapterIndex: -1
            });
        } else if (tracks.length > 0 && duration > cursor) {
            tracks[tracks.length - 1].to = duration;
        }

        // Official Bilibili percentage layout: totalGap = (N - 1) * gapPercent, usable = 100 - totalGap
        const gapCount = Math.max(0, tracks.length - 1);
        const gapPercent = gapCount > 0
            ? Math.min(CONFIG.SEGMENT_GAP_PERCENT, CONFIG.MAX_TOTAL_GAP_PERCENT / gapCount)
            : 0;
        const usablePercent = 100 - gapCount * gapPercent;

        let leftCursor = 0;
        for (let i = 0; i < tracks.length; i++) {
            const t = tracks[i];
            const widthPct = ((t.to - t.from) / duration) * usablePercent;
            t.leftPct = leftCursor;
            t.widthPct = widthPct;
            leftCursor += widthPct + gapPercent;
        }

        return { chapters, tracks, gapPercent };
    }

    function findTrackIndexAtTime(tracks, timeSec) {
        if (!tracks.length) return -1;
        for (let i = 0; i < tracks.length; i++) {
            const t = tracks[i];
            if (timeSec >= t.from && (timeSec < t.to || i === tracks.length - 1)) {
                return i;
            }
        }
        return -1;
    }

    function findChapterAtTime(chapters, timeSec) {
        if (!chapters.length) return null;
        for (let i = 0; i < chapters.length; i++) {
            const c = chapters[i];
            if (timeSec >= c.from && timeSec < c.to) {
                return c;
            }
        }
        const last = chapters[chapters.length - 1];
        if (last && Math.abs(timeSec - last.to) < 0.25) {
            return last;
        }
        return null;
    }

    function buildExportJson(identity, title, segments, extraMeta = null) {
        const payload = {
            bvid: identity ? identity.bvid : '',
            page: identity ? identity.page : 1,
            title: title || ''
        };
        if (extraMeta && typeof extraMeta === 'object') {
            Object.assign(payload, extraMeta);
        }
        payload.segments = segments.map((s) => {
            const out = {
                from: Number(s.from.toFixed(2)),
                time: formatSeconds(s.from),
                title: s.title
            };
            if (Number.isFinite(s.to)) {
                out.to = Number(s.to.toFixed(2));
            }
            if (s.desc) out.desc = s.desc;
            if (s.color) out.color = s.color;
            if (s.imgUrl) out.imgUrl = s.imgUrl;
            return out;
        });
        return JSON.stringify(payload, null, 2);
    }

    function normalizeOfficialViewPoints(viewPoints) {
        if (!Array.isArray(viewPoints) || viewPoints.length === 0) return [];
        const chapterPoints = viewPoints.filter((p) => p && Number(p.type) === 2);
        const source = chapterPoints.length > 0 ? chapterPoints : viewPoints;
        const result = [];

        for (const p of source) {
            if (!p || typeof p !== 'object') continue;
            const fromSec = parseTimeToSeconds(p.from);
            const title = typeof p.content === 'string' ? p.content.trim() : '';
            if (fromSec === null || !title) continue;

            const toSec = parseTimeToSeconds(p.to);
            const imgUrl = sanitizeImageUrl(p.imgUrl || p.img_url || '');
            const seg = { from: fromSec, title };
            if (toSec !== null && toSec > fromSec) seg.to = toSec;
            if (imgUrl) seg.imgUrl = imgUrl;
            result.push(seg);
        }

        result.sort((a, b) => a.from - b.from);
        return result;
    }

    function buildSampleJson(identity, videoTitle, duration) {
        const d = Number.isFinite(duration) && duration >= 60 ? Math.floor(duration) : 600;
        const p1 = Math.floor(d * 0.15);
        const p2 = Math.floor(d * 0.42);
        const p3 = Math.floor(d * 0.72);
        const p4 = Math.floor(d * 0.9);

        return JSON.stringify(
            {
                bvid: identity ? identity.bvid : 'BV1vL411G7N7',
                page: identity ? identity.page : 1,
                title: videoTitle || '示例个人分段',
                segments: [
                    { time: '00:00', title: '开场与背景介绍' },
                    { time: formatSeconds(p1), title: '核心内容讲解', desc: '可选：补充该段要点说明' },
                    { time: formatSeconds(p2), title: '重点演示与细节' },
                    { time: formatSeconds(p3), title: '注意事项与常见误区' },
                    { time: formatSeconds(p4), title: '总结回顾' }
                ]
            },
            null,
            2
        );
    }

    // =========================================================================
    // DOM Helpers (safe text-only creation, never raw innerHTML for user input)
    // =========================================================================
    function el(tag, props = {}, children = []) {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (v === undefined || v === null) continue;
            if (k === 'className') {
                node.className = v;
            } else if (k === 'text') {
                node.textContent = v;
            } else if (k === 'style' && typeof v === 'object') {
                Object.assign(node.style, v);
            } else if (k === 'dataset' && typeof v === 'object') {
                Object.assign(node.dataset, v);
            } else if (k.startsWith('on') && typeof v === 'function') {
                node.addEventListener(k.slice(2).toLowerCase(), v);
            } else {
                node.setAttribute(k, String(v));
            }
        }
        const list = Array.isArray(children) ? children : [children];
        for (const child of list) {
            if (child === undefined || child === null || child === false) continue;
            if (typeof child === 'string' || typeof child === 'number') {
                node.appendChild(document.createTextNode(String(child)));
            } else {
                node.appendChild(child);
            }
        }
        return node;
    }

    function createOfficialSvgIcon(pathD, viewBox = '0 0 16 16') {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('xmlns', ns);
        svg.setAttribute('data-pointer', 'none');
        svg.setAttribute('viewBox', viewBox);
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', pathD);
        svg.appendChild(path);

        const wrap = el('span', { className: 'bpx-common-svg-icon' });
        wrap.appendChild(svg);
        return wrap;
    }

    function createLogoSvg(size = 22) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('xmlns', ns);
        svg.setAttribute('viewBox', '0 0 128 128');
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
        svg.style.display = 'block';
        svg.style.flexShrink = '0';

        const mk = (tag, attrs) => {
            const node = document.createElementNS(ns, tag);
            for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
            return node;
        };

        svg.appendChild(mk('rect', { width: '128', height: '128', rx: '30', fill: '#00AEEC' }));
        svg.appendChild(mk('path', {
            d: 'M43 22 L54.5 35.5 M85 22 L73.5 35.5',
            fill: 'none',
            stroke: '#FFFFFF',
            'stroke-width': '7.5',
            'stroke-linecap': 'round'
        }));
        svg.appendChild(mk('rect', { x: '20', y: '34', width: '88', height: '62', rx: '16', fill: '#FFFFFF' }));
        svg.appendChild(mk('path', {
            d: 'M57 46.5 C57 44.6 59.1 43.4 60.7 44.4 L75.5 53.4 C77.1 54.4 77.1 56.6 75.5 57.6 L60.7 66.6 C59.1 67.6 57 66.4 57 64.5 Z',
            fill: '#00AEEC'
        }));
        svg.appendChild(mk('rect', { x: '30', y: '76', width: '21', height: '8', rx: '3', fill: '#00AEEC' }));
        svg.appendChild(mk('rect', { x: '54.5', y: '74.5', width: '25', height: '11', rx: '3.5', fill: '#FB7299' }));
        svg.appendChild(mk('rect', { x: '83', y: '76', width: '15', height: '8', rx: '3', fill: '#BFE8F9' }));
        svg.appendChild(mk('rect', { x: '40', y: '102', width: '14', height: '5', rx: '2.5', fill: '#FFFFFF', 'fill-opacity': '0.88' }));
        svg.appendChild(mk('rect', { x: '74', y: '102', width: '14', height: '5', rx: '2.5', fill: '#FFFFFF', 'fill-opacity': '0.88' }));
        return svg;
    }

    function downloadTextFile(filename, content) {
        const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // =========================================================================
    // Styles: 1:1 Official Bilibili Player Integration + Adaptive Modal Theme
    // =========================================================================
    function injectStyles() {
        GM_addStyle(`
            /* --- Clean non-destructive hiding of native schedule/viewpoint while custom segments are active --- */
            .bpx-player-container.bps-custom-active .bpx-player-progress > .bpx-player-progress-schedule-wrap:not(.bps-schedule-wrap) {
                opacity: 0 !important;
                pointer-events: none !important;
            }
            .bpx-player-container.bps-custom-active .bpx-player-shadow-progress-area > .bpx-player-shadow-progress-schedule-wrap:not(.bps-shadow-wrap) {
                opacity: 0 !important;
            }
            .bpx-player-container.bps-custom-active .bpx-player-progress-hotspot:not(.bps-hotspot) {
                display: none !important;
            }
            .bpx-player-container.bps-custom-active .bpx-player-ctrl-viewpoint:not(.bps-viewpoint-ctrl) {
                display: none !important;
            }
            html.bps-page-custom-active .bpx-player-viewpoint:not(.bps-sidebar-viewpoint) {
                display: none !important;
            }

            /* --- Official-class progress schedule wrapper tweaks --- */
            .bps-schedule-wrap {
                pointer-events: none;
            }
            .bps-schedule-wrap .bpx-player-progress-schedule,
            .bps-schedule-wrap .bpx-player-progress-schedule-padding {
                pointer-events: none;
            }
            .bps-schedule-wrap .bpx-player-progress-schedule.bps-seg-filler {
                background-color: rgba(255, 255, 255, 0.12);
            }
            .bps-shadow-wrap {
                position: absolute !important;
                inset: 0 !important;
                pointer-events: none;
            }
            .bps-shadow-wrap .bpx-player-progress-schedule.bps-seg-filler {
                background-color: rgba(255, 255, 255, 0.12);
            }

            /* Fallback tooltip only if native .bpx-player-progress-popup is missing */
            .bps-fallback-tooltip {
                position: absolute;
                bottom: 22px;
                transform: translateX(-50%);
                background-color: rgba(20, 20, 20, 0.9);
                color: #fff;
                font-size: 12px;
                line-height: 18px;
                padding: 6px 8px;
                border-radius: 2px;
                white-space: nowrap;
                max-width: 160px;
                overflow: hidden;
                text-overflow: ellipsis;
                pointer-events: none;
                display: none;
                z-index: 20;
            }

            /* --- Official bottom-left chapter control & hover dropdown refinements --- */
            .bps-viewpoint-ctrl .bpx-player-ctrl-viewpoint-menu-wrap {
                overflow-y: auto;
                z-index: 75;
                scrollbar-width: thin;
                scrollbar-color: rgba(255, 255, 255, 0.35) transparent;
            }
            .bps-viewpoint-ctrl .bpx-player-ctrl-viewpoint-menu {
                list-style: none;
            }
            .bps-viewpoint-ctrl .bpx-player-ctrl-viewpoint-menu-item.bpx-state-active .bpx-player-ctrl-viewpoint-menu-item-content {
                color: var(--bpx-primary-color, #00a1d6);
            }

            /* --- Official right-sidebar "章节" card (.bpx-player-viewpoint) refinements --- */
            .bps-sidebar-viewpoint .bpx-player-viewpoint-body {
                overflow-y: auto;
                scrollbar-width: thin;
                scrollbar-color: rgba(128, 128, 128, 0.45) transparent;
            }
            .bps-sidebar-viewpoint .bpx-player-viewpoint-menu {
                list-style: none;
            }
            .bps-sidebar-viewpoint .bpx-player-viewpoint-menu-item-cover.bps-cover-placeholder {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 2px;
                color: var(--bpx-aux-content-font2, #61666d);
                font-variant-numeric: tabular-nums;
                background: linear-gradient(135deg, var(--bpx-aux-cover-bg, #c9ccd0), var(--bpx-aux-header-bg, #f1f2f3));
            }
            .bps-cover-placeholder-index {
                font-size: 11px;
                line-height: 14px;
                opacity: 0.72;
                font-weight: 500;
            }
            .bps-cover-placeholder-time {
                font-size: 13px;
                line-height: 18px;
                font-weight: 600;
                color: var(--bpx-aux-content-font1, #18191c);
                opacity: 0.85;
            }
            .bps-sidebar-viewpoint .bpx-player-viewpoint-menu-item.bpx-state-active .bps-cover-placeholder-time {
                color: var(--bpx-primary-color, #00aeec);
                opacity: 1;
            }
            .bps-sidebar-viewpoint .bpx-player-viewpoint-header-manage {
                position: absolute;
                right: 44px;
                top: 0;
                height: 100%;
                display: inline-flex;
                align-items: center;
                font-size: 12px;
                font-weight: 400;
                color: var(--bpx-aux-content-font2, #61666d);
                cursor: pointer;
                transition: color 0.15s ease;
            }
            .bps-sidebar-viewpoint .bpx-player-viewpoint-header-manage:hover {
                color: var(--bpx-primary-color, #00aeec);
            }

            /* --- Bottom-right "分段" button matching native .bpx-player-ctrl-subtitle / playbackrate --- */
            .bps-ctrl-manage-btn {
                font-size: 14px;
                margin: 0 12px 0 6px;
                width: auto !important;
                height: 22px;
                line-height: 22px;
                color: rgba(255, 255, 255, 0.8);
                cursor: pointer;
                user-select: none;
                text-align: center;
                transition: color 0.15s ease;
            }
            .bps-ctrl-manage-btn:hover {
                color: #fff;
            }
            .bps-ctrl-manage-result {
                cursor: pointer;
                font-weight: 600;
                white-space: nowrap;
                line-height: inherit;
            }
            .bps-ctrl-manage-btn.bps-has-data .bps-ctrl-manage-result {
                color: var(--bpx-primary-color, #00aeec);
            }
            .bps-ctrl-manage-btn.bps-has-data.bps-paused-data .bps-ctrl-manage-result {
                color: rgba(255, 255, 255, 0.55);
            }
            @media screen and (min-width: 750px) {
                .bpx-player-container[data-screen="full"]:not(.bpx-state-controls-small) .bps-ctrl-manage-btn,
                .bpx-player-container[data-screen="web"]:not(.bpx-state-controls-small) .bps-ctrl-manage-btn {
                    font-size: 16px;
                    margin: 0 8px;
                }
            }

            /* --- Manager Modal (adapts cleanly to Bilibili Light & Dark themes via CSS vars) --- */
            .bps-modal-backdrop {
                position: fixed;
                inset: 0;
                z-index: 2147483000;
                background: rgba(0, 0, 0, 0.52);
                backdrop-filter: blur(3px);
                -webkit-backdrop-filter: blur(3px);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 20px;
                box-sizing: border-box;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
            }
            .bps-modal {
                width: 640px;
                max-width: 100%;
                max-height: 86vh;
                background: var(--bg1, #18191c);
                color: var(--text1, #e7e9ec);
                border: 1px solid var(--line_regular, rgba(255, 255, 255, 0.12));
                border-radius: 10px;
                box-shadow: 0 18px 50px rgba(0, 0, 0, 0.38);
                display: flex;
                flex-direction: column;
                overflow: hidden;
                text-align: left;
                line-height: 1.5;
                font-size: 13px;
            }
            .bps-modal * {
                box-sizing: border-box;
            }
            .bps-modal-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 15px 20px;
                border-bottom: 1px solid var(--line_regular, rgba(255, 255, 255, 0.08));
                background: var(--bg2, #1f2024);
            }
            .bps-modal-title-group {
                display: flex;
                align-items: center;
                gap: 10px;
                min-width: 0;
            }
            .bps-modal-title {
                font-size: 16px;
                font-weight: 600;
                color: var(--text1, #fff);
                margin: 0;
            }
            .bps-video-badge {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 2px 9px;
                border-radius: 999px;
                background: rgba(0, 174, 236, 0.14);
                color: var(--bpx-primary-color, #00aeec);
                font-size: 12px;
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
            }
            .bps-modal-header-right {
                display: flex;
                align-items: center;
                gap: 12px;
                flex-shrink: 0;
            }
            .bps-switch-label {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                font-size: 12px;
                color: var(--text2, #9499a0);
                cursor: pointer;
                user-select: none;
            }
            .bps-switch-input {
                accent-color: var(--bpx-primary-color, #00aeec);
                width: 15px;
                height: 15px;
                cursor: pointer;
            }
            .bps-modal-close {
                width: 28px;
                height: 28px;
                border: none;
                border-radius: 6px;
                background: transparent;
                color: var(--text2, #9499a0);
                font-size: 18px;
                line-height: 1;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                transition: background-color 0.15s ease, color 0.15s ease;
            }
            .bps-modal-close:hover {
                background: var(--bg3, rgba(128, 128, 128, 0.18));
                color: var(--text1, #fff);
            }

            .bps-tabs {
                display: flex;
                gap: 4px;
                padding: 0 20px;
                background: var(--bg2, #1f2024);
                border-bottom: 1px solid var(--line_regular, rgba(255, 255, 255, 0.08));
            }
            .bps-tab {
                position: relative;
                border: none;
                background: transparent;
                color: var(--text2, #9499a0);
                padding: 10px 14px;
                font-size: 13px;
                font-weight: 500;
                cursor: pointer;
                transition: color 0.15s ease;
            }
            .bps-tab:hover {
                color: var(--text1, #e7e9ec);
            }
            .bps-tab.bps-tab-active {
                color: var(--bpx-primary-color, #00aeec);
            }
            .bps-tab.bps-tab-active::after {
                content: "";
                position: absolute;
                left: 10px;
                right: 10px;
                bottom: 0;
                height: 2px;
                border-radius: 2px 2px 0 0;
                background: var(--bpx-primary-color, #00aeec);
            }

            .bps-modal-body {
                padding: 18px 20px;
                overflow-y: auto;
                flex: 1;
                display: flex;
                flex-direction: column;
                gap: 14px;
            }

            .bps-dropzone {
                border: 1.5px dashed rgba(0, 174, 236, 0.5);
                border-radius: 8px;
                padding: 16px;
                background: rgba(0, 174, 236, 0.06);
                text-align: center;
                cursor: pointer;
                transition: border-color 0.15s ease, background-color 0.15s ease;
            }
            .bps-dropzone:hover,
            .bps-dropzone.bps-dragover {
                border-color: var(--bpx-primary-color, #00aeec);
                background: rgba(0, 174, 236, 0.12);
            }
            .bps-dropzone-main {
                font-size: 14px;
                font-weight: 500;
                color: var(--text1, #fff);
                margin-bottom: 4px;
            }
            .bps-dropzone-sub {
                font-size: 12px;
                color: var(--text3, #9499a0);
            }

            .bps-toolbar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 8px;
            }
            .bps-btn {
                border: 1px solid var(--line_regular, rgba(128, 128, 128, 0.25));
                background: var(--bg2, rgba(128, 128, 128, 0.12));
                color: var(--text1, #e7e9ec);
                border-radius: 6px;
                padding: 6px 12px;
                font-size: 12px;
                font-weight: 500;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                gap: 5px;
                transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
            }
            .bps-btn:hover {
                background: var(--bg3, rgba(128, 128, 128, 0.22));
            }
            .bps-btn-primary {
                background: var(--bpx-primary-color, #00aeec);
                border-color: var(--bpx-primary-color, #00aeec);
                color: #fff;
            }
            .bps-btn-primary:hover {
                filter: brightness(0.94);
                color: #fff;
            }
            .bps-btn-danger {
                color: #fb7299;
                border-color: rgba(251, 114, 153, 0.4);
                background: rgba(251, 114, 153, 0.08);
            }
            .bps-btn-danger:hover {
                background: rgba(251, 114, 153, 0.18);
                border-color: rgba(251, 114, 153, 0.65);
            }

            .bps-textarea {
                width: 100%;
                min-height: 190px;
                padding: 12px;
                border-radius: 8px;
                border: 1px solid var(--line_regular, rgba(128, 128, 128, 0.28));
                background: var(--bg2, #111214);
                color: var(--text1, #e7e9ec);
                font-family: "Cascadia Code", "JetBrains Mono", Consolas, Monaco, monospace;
                font-size: 12px;
                line-height: 1.55;
                resize: vertical;
                outline: none;
                tab-size: 2;
            }
            .bps-textarea:focus {
                border-color: var(--bpx-primary-color, #00aeec);
                box-shadow: 0 0 0 2px rgba(0, 174, 236, 0.18);
            }

            .bps-status-box {
                padding: 9px 12px;
                border-radius: 6px;
                font-size: 12px;
                line-height: 1.5;
            }
            .bps-status-ok {
                background: rgba(16, 185, 129, 0.12);
                border: 1px solid rgba(16, 185, 129, 0.35);
                color: #10b981;
            }
            .bps-status-warn {
                background: rgba(245, 158, 11, 0.12);
                border: 1px solid rgba(245, 158, 11, 0.35);
                color: #d97706;
            }
            .bps-status-err {
                background: rgba(239, 68, 68, 0.12);
                border: 1px solid rgba(239, 68, 68, 0.4);
                color: #ef4444;
            }

            .bps-list {
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .bps-list-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 9px 12px;
                border-radius: 7px;
                background: var(--bg2, rgba(128, 128, 128, 0.08));
                border: 1px solid var(--line_regular, rgba(128, 128, 128, 0.14));
                transition: background-color 0.12s ease;
            }
            .bps-list-row:hover {
                background: var(--bg3, rgba(128, 128, 128, 0.14));
            }
            .bps-list-row-left {
                min-width: 0;
                flex: 1;
            }
            .bps-list-row-title {
                font-size: 13px;
                color: var(--text1, #fff);
                font-weight: 500;
                display: flex;
                align-items: center;
                gap: 7px;
                word-break: break-word;
            }
            .bps-color-dot {
                width: 6px;
                height: 6px;
                border-radius: 50%;
                flex-shrink: 0;
            }
            .bps-list-row-sub {
                font-size: 11px;
                color: var(--text3, #9499a0);
                margin-top: 2px;
                font-variant-numeric: tabular-nums;
            }
            .bps-list-row-actions {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
            }
            .bps-empty {
                padding: 30px 16px;
                text-align: center;
                color: var(--text3, #9499a0);
                font-size: 13px;
            }
            .bps-modal-footer {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 12px 20px;
                border-top: 1px solid var(--line_regular, rgba(255, 255, 255, 0.08));
                background: var(--bg2, #1f2024);
            }
            .bps-footer-hint {
                font-size: 11px;
                color: var(--text3, #798089);
            }

            /* --- Toast --- */
            .bps-toast {
                position: fixed;
                top: 72px;
                left: 50%;
                transform: translateX(-50%) translateY(-10px);
                z-index: 2147483100;
                background: rgba(20, 20, 20, 0.92);
                color: #fff;
                border-radius: 6px;
                padding: 8px 16px;
                font-size: 13px;
                box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.2s ease, transform 0.2s ease;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
            }
            .bps-toast.bps-toast-show {
                opacity: 1;
                transform: translateX(-50%) translateY(0);
            }
        `);
    }

    // =========================================================================
    // Toast Notification
    // =========================================================================
    let activeToast = null;
    let toastTimer = null;

    function showToast(message) {
        if (activeToast) {
            activeToast.remove();
            activeToast = null;
        }
        clearTimeout(toastTimer);

        const mountRoot = document.fullscreenElement || document.body;
        if (!mountRoot) return;

        const toast = el('div', { className: 'bps-toast', text: message });
        mountRoot.appendChild(toast);
        activeToast = toast;

        requestAnimationFrame(() => toast.classList.add('bps-toast-show'));
        toastTimer = setTimeout(() => {
            toast.classList.remove('bps-toast-show');
            setTimeout(() => {
                if (activeToast === toast) {
                    toast.remove();
                    activeToast = null;
                }
            }, 220);
        }, CONFIG.TOAST_DURATION_MS);
    }

    // =========================================================================
    // Main Controller
    // =========================================================================
    class BilibiliPersonalSegmentsController {
        constructor() {
            this.identity = null;
            this.record = null;
            this.chapters = [];
            this.tracks = [];
            this.gapPercent = CONFIG.SEGMENT_GAP_PERCENT;
            this.lastDuration = 0;
            this.lastActiveChapterIndex = -2;
            this.hoveredTrackIndex = -1;
            this.addedViewpointLeftClass = false;
            this.sidebarOpen = false;
            this.menuPinned = false;
            this.hoverCloseTimer = null;
            this.officialCache = new Map(); // videoKey -> normalized official segments[]

            // Player DOM refs
            this.playerContainer = null;
            this.media = null;
            this.progressWrap = null;
            this.progressBar = null;
            this.progressPopup = null;
            this.shadowArea = null;
            this.ctrlBottomLeft = null;
            this.ctrlBottomRight = null;

            // Injected UI refs
            this.scheduleWrap = null;
            this.shadowWrap = null;
            this.hoverHotspot = null;
            this.fallbackTooltip = null;
            this.chapterCtrl = null;
            this.chapterTriggerLabel = null;
            this.chapterMenuWrap = null;
            this.chapterMenuList = null;
            this.chapterItemEls = [];
            this.sidebarCard = null;
            this.sidebarItemEls = [];
            this.manageBtn = null;
            this.modalBackdrop = null;

            // Cached segment fill nodes for zero-query per-frame updates
            this.mainSegNodes = [];
            this.shadowSegNodes = [];

            // Lifecycle handles
            this.rafId = 0;
            this.heartbeatId = 0;
            this.domObserver = null;
            this.mediaAbort = null;
            this.hoverAbort = null;
            this.documentClickHandler = null;
            this.keydownHandler = null;
            this.fullscreenHandler = null;
            this.syncingVideo = false;
        }

        async start() {
            injectStyles();
            this.registerMenuCommands();
            this.bindGlobalListeners();
            await this.syncForCurrentPage(true);

            this.heartbeatId = setInterval(() => {
                this.checkEnvironmentChanges();
            }, CONFIG.HEARTBEAT_MS);

            this.setupDomObserver();
            window.addEventListener('beforeunload', () => this.destroy());
        }

        destroy() {
            this.stopRaf();
            clearInterval(this.heartbeatId);
            clearTimeout(this.hoverCloseTimer);
            if (this.domObserver) this.domObserver.disconnect();
            if (this.mediaAbort) this.mediaAbort.abort();
            if (this.hoverAbort) this.hoverAbort.abort();
            if (this.documentClickHandler) {
                document.removeEventListener('click', this.documentClickHandler);
            }
            if (this.keydownHandler) {
                document.removeEventListener('keydown', this.keydownHandler);
            }
            if (this.fullscreenHandler) {
                document.removeEventListener('fullscreenchange', this.fullscreenHandler);
            }
        }

        registerMenuCommands() {
            if (typeof GM_registerMenuCommand !== 'function') return;
            GM_registerMenuCommand('📂 上传 / 管理当前视频个人分段 (JSON)', () => this.openModal('import'));
            GM_registerMenuCommand('📑 查看已保存的视频分段列表', () => this.openModal('saved'));
            GM_registerMenuCommand('🔄 开关当前视频个人分段', () => this.toggleCurrentEnabled());
            GM_registerMenuCommand('⬇ 导出当前个人分段 JSON', () => this.exportCurrentJson());
            GM_registerMenuCommand('📤 导出视频自带官方分段 JSON', () => this.exportOfficialJson());
        }

        bindGlobalListeners() {
            if (window.onurlchange === null) {
                window.addEventListener('urlchange', () => this.syncForCurrentPage(false));
            }
            window.addEventListener('popstate', () => this.syncForCurrentPage(false));
            window.addEventListener('hashchange', () => this.syncForCurrentPage(false));

            this.documentClickHandler = (e) => {
                if (this.menuPinned && this.chapterCtrl && !this.chapterCtrl.contains(e.target)) {
                    this.menuPinned = false;
                    this.chapterCtrl.classList.remove('bpx-state-show');
                }
            };
            document.addEventListener('click', this.documentClickHandler);

            this.keydownHandler = (e) => {
                if (this.modalBackdrop) {
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        this.closeModal();
                    }
                    return;
                }
                const target = e.target;
                if (target && target.matches && target.matches('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
                    return;
                }
                if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                    if (e.key === '[' || e.code === 'BracketLeft') {
                        if (this.isCustomActive() && this.chapters.length > 0) {
                            e.preventDefault();
                            this.jumpRelativeChapter(-1);
                        }
                    } else if (e.key === ']' || e.code === 'BracketRight') {
                        if (this.isCustomActive() && this.chapters.length > 0) {
                            e.preventDefault();
                            this.jumpRelativeChapter(1);
                        }
                    }
                }
            };
            document.addEventListener('keydown', this.keydownHandler);

            this.fullscreenHandler = () => {
                if (!this.modalBackdrop) return;
                const mountRoot = document.fullscreenElement || document.body;
                if (mountRoot && this.modalBackdrop.parentNode !== mountRoot) {
                    mountRoot.appendChild(this.modalBackdrop);
                }
            };
            document.addEventListener('fullscreenchange', this.fullscreenHandler);
        }

        setupDomObserver() {
            let debounceTimer = null;
            const target = document.getElementById('bilibili-player') || document.body;
            if (!target) return;

            this.domObserver = new MutationObserver(() => {
                clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => {
                    this.checkEnvironmentChanges();
                }, 250);
            });
            this.domObserver.observe(target, { childList: true, subtree: true });
        }

        async checkEnvironmentChanges() {
            const nextIdentity = getVideoIdentity();
            const currentKey = this.identity ? this.identity.key : null;
            const nextKey = nextIdentity ? nextIdentity.key : null;

            if (nextKey !== currentKey) {
                await this.syncForCurrentPage(false);
                return;
            }

            if (!this.identity) return;

            const container = document.querySelector(CONFIG.SELECTORS.playerContainer);
            const media = this.findMediaElement(container);
            const progressBar = container ? container.querySelector(CONFIG.SELECTORS.progressBar) : null;
            const ctrlRight = container ? container.querySelector(CONFIG.SELECTORS.ctrlBottomRight) : null;

            const playerChanged =
                container !== this.playerContainer ||
                media !== this.media ||
                progressBar !== this.progressBar ||
                (ctrlRight && (!this.manageBtn || !ctrlRight.contains(this.manageBtn)));

            if (playerChanged && container && progressBar) {
                this.bindPlayerDom(container, media);
                this.renderAll();
                return;
            }

            // Ensure our viewpoint button stays at the end of bottom-left (after extension buttons like camera / frame-step)
            if (this.chapterCtrl && this.ctrlBottomLeft && this.ctrlBottomLeft.lastElementChild !== this.chapterCtrl) {
                this.ctrlBottomLeft.appendChild(this.chapterCtrl);
            }

            const dur = this.getVideoDuration();
            if (dur > 0 && Math.abs(dur - this.lastDuration) > 0.5 && this.isCustomActive()) {
                this.renderAll();
            }
        }

        findMediaElement(container) {
            const root = container || document;
            return (
                root.querySelector(`${CONFIG.SELECTORS.videoWrap} video`) ||
                root.querySelector(`${CONFIG.SELECTORS.videoWrap} bwp-video`) ||
                root.querySelector('video') ||
                root.querySelector('bwp-video')
            );
        }

        getVideoDuration() {
            if (this.media && Number.isFinite(this.media.duration) && this.media.duration > 0) {
                return this.media.duration;
            }
            const durEl = this.playerContainer
                ? this.playerContainer.querySelector(CONFIG.SELECTORS.ctrlDuration)
                : document.querySelector(CONFIG.SELECTORS.ctrlDuration);
            if (durEl && durEl.textContent) {
                const parsed = parseTimeToSeconds(durEl.textContent.trim());
                if (parsed && parsed > 0) return parsed;
            }
            return 0;
        }

        getCurrentTime() {
            if (this.media && Number.isFinite(this.media.currentTime)) {
                return this.media.currentTime;
            }
            return 0;
        }

        seekTo(seconds) {
            if (!this.media || !Number.isFinite(seconds)) return;
            const dur = this.getVideoDuration();
            const clamped = dur > 0 ? Math.max(0, Math.min(dur - 0.05, seconds)) : Math.max(0, seconds);
            try {
                this.media.currentTime = clamped;
                this.updatePlaybackProgress();
            } catch (err) {
                console.error('[BPS] seekTo failed:', err);
            }
        }

        isCustomActive() {
            return Boolean(
                this.record &&
                this.record.enabled !== false &&
                Array.isArray(this.record.segments) &&
                this.record.segments.length > 0
            );
        }

        async syncForCurrentPage(forceReload) {
            if (this.syncingVideo) return;
            this.syncingVideo = true;
            try {
                const nextIdentity = getVideoIdentity();
                const changed = forceReload || (nextIdentity?.key !== this.identity?.key);
                this.identity = nextIdentity;

                if (!this.identity) {
                    this.record = null;
                    this.sidebarOpen = false;
                    this.clearRenderedBar();
                    return;
                }

                if (changed) {
                    this.record = await Storage.getVideoRecord(this.identity.key);
                    this.lastDuration = 0;
                    this.lastActiveChapterIndex = -2;
                    this.sidebarOpen = false;
                }

                const container = await this.waitForPlayerContainer(12000);
                if (!container) return;

                const media = this.findMediaElement(container);
                this.bindPlayerDom(container, media);
                this.renderAll();
            } finally {
                this.syncingVideo = false;
            }
        }

        waitForPlayerContainer(timeoutMs = 12000) {
            return new Promise((resolve) => {
                const check = () => {
                    const c = document.querySelector(CONFIG.SELECTORS.playerContainer);
                    if (c && c.querySelector(CONFIG.SELECTORS.progressBar) && c.querySelector(CONFIG.SELECTORS.ctrlBottomRight)) {
                        return c;
                    }
                    return null;
                };
                const existing = check();
                if (existing) return resolve(existing);

                const observer = new MutationObserver(() => {
                    const found = check();
                    if (found) {
                        clearTimeout(timer);
                        observer.disconnect();
                        resolve(found);
                    }
                });
                observer.observe(document.documentElement, { childList: true, subtree: true });

                const timer = setTimeout(() => {
                    observer.disconnect();
                    resolve(document.querySelector(CONFIG.SELECTORS.playerContainer));
                }, timeoutMs);
            });
        }

        bindPlayerDom(container, media) {
            this.playerContainer = container;
            this.progressWrap = container.querySelector(CONFIG.SELECTORS.progressWrap);
            this.progressBar = container.querySelector(CONFIG.SELECTORS.progressBar);
            this.progressPopup = container.querySelector(CONFIG.SELECTORS.progressPopup);
            this.shadowArea = container.querySelector(CONFIG.SELECTORS.shadowArea);
            this.ctrlBottomLeft = container.querySelector(CONFIG.SELECTORS.ctrlBottomLeft);
            this.ctrlBottomRight = container.querySelector(CONFIG.SELECTORS.ctrlBottomRight);

            if (media !== this.media) {
                if (this.mediaAbort) this.mediaAbort.abort();
                this.media = media;
                if (this.media) {
                    this.mediaAbort = new AbortController();
                    const { signal } = this.mediaAbort;

                    const onMetadata = () => {
                        const dur = this.getVideoDuration();
                        if (dur > 0 && Math.abs(dur - this.lastDuration) > 0.5) {
                            this.renderAll();
                        } else {
                            this.updatePlaybackProgress();
                        }
                    };
                    const onProgress = () => this.updatePlaybackProgress();
                    const onPlay = () => this.startRaf();
                    const onPauseOrEnd = () => {
                        this.stopRaf();
                        this.updatePlaybackProgress();
                    };

                    this.media.addEventListener('loadedmetadata', onMetadata, { signal });
                    this.media.addEventListener('durationchange', onMetadata, { signal });
                    this.media.addEventListener('timeupdate', onProgress, { signal });
                    this.media.addEventListener('seeking', onProgress, { signal });
                    this.media.addEventListener('seeked', onProgress, { signal });
                    this.media.addEventListener('progress', onProgress, { signal });
                    this.media.addEventListener('play', onPlay, { signal });
                    this.media.addEventListener('playing', onPlay, { signal });
                    this.media.addEventListener('pause', onPauseOrEnd, { signal });
                    this.media.addEventListener('ended', onPauseOrEnd, { signal });
                }
            }

            this.ensureManageButton();
            this.bindHoverEvents();
        }

        ensureManageButton() {
            if (!this.ctrlBottomRight) return;
            const existing = this.ctrlBottomRight.querySelector('.bps-ctrl-manage-btn');
            if (existing) {
                this.manageBtn = existing;
                this.updateManageButtonState();
                return;
            }

            const resultText = el('div', { className: 'bps-ctrl-manage-result', text: '分段' });
            const btn = el(
                'div',
                {
                    className: 'bpx-player-ctrl-btn bps-ctrl-manage-btn',
                    role: 'button',
                    tabindex: '0',
                    'aria-label': '个人分段',
                    title: '个人分段进度条（上传/管理 JSON）',
                    onMousedown: (e) => e.stopPropagation(),
                    onClick: (e) => {
                        e.stopPropagation();
                        this.openModal('import');
                    },
                    onKeydown: (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            this.openModal('import');
                        }
                    }
                },
                [resultText]
            );

            this.ctrlBottomRight.insertBefore(btn, this.ctrlBottomRight.firstChild);
            this.manageBtn = btn;
            this.updateManageButtonState();
        }

        updateManageButtonState() {
            if (!this.manageBtn) return;
            const hasSegments = Boolean(this.record && Array.isArray(this.record.segments) && this.record.segments.length > 0);
            const active = this.isCustomActive();
            this.manageBtn.classList.toggle('bps-has-data', hasSegments);
            this.manageBtn.classList.toggle('bps-paused-data', hasSegments && !active);
            if (active) {
                this.manageBtn.title = `个人分段已启用（${this.record.segments.length} 段）- 点击上传/管理 JSON`;
            } else if (hasSegments) {
                this.manageBtn.title = `个人分段已暂停（${this.record.segments.length} 段）- 点击管理`;
            } else {
                this.manageBtn.title = '个人分段进度条（点击上传 JSON）';
            }
        }

        bindHoverEvents() {
            if (this.hoverAbort) this.hoverAbort.abort();
            if (!this.progressWrap || !this.progressBar) return;

            this.hoverAbort = new AbortController();
            const { signal } = this.hoverAbort;

            const onPointerMove = (e) => {
                if (!this.isCustomActive() || this.tracks.length === 0 || this.lastDuration <= 0) return;
                const rect = this.progressBar.getBoundingClientRect();
                if (rect.width <= 0) return;

                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const hoverSec = ratio * this.lastDuration;
                const idx = findTrackIndexAtTime(this.tracks, hoverSec);
                this.setHoveredTrack(idx, ratio, hoverSec);
            };

            const onPointerLeave = () => {
                this.setHoveredTrack(-1, 0, 0);
            };

            this.progressWrap.addEventListener('mousemove', onPointerMove, { signal });
            this.progressWrap.addEventListener('mouseleave', onPointerLeave, { signal });
        }

        setHoveredTrack(index, ratio, hoverSec) {
            if (this.hoveredTrackIndex !== index) {
                if (this.hoveredTrackIndex >= 0 && this.mainSegNodes[this.hoveredTrackIndex]) {
                    this.mainSegNodes[this.hoveredTrackIndex].segEl.classList.remove('hover');
                }
                this.hoveredTrackIndex = index;
                if (index >= 0 && this.mainSegNodes[index] && !this.mainSegNodes[index].track.isFiller) {
                    this.mainSegNodes[index].segEl.classList.add('hover');
                }
            }

            const track = index >= 0 ? this.tracks[index] : null;
            const hasTitle = Boolean(track && !track.isFiller && track.title);

            if (this.hoverHotspot && this.progressPopup) {
                // Uses native .bpx-player-progress-hotspot:empty { display: none; } automatically
                this.hoverHotspot.textContent = hasTitle ? track.title : '';
            } else if (this.fallbackTooltip) {
                if (hasTitle) {
                    this.fallbackTooltip.textContent = `${formatSeconds(hoverSec)} ${track.title}`;
                    this.fallbackTooltip.style.left = `${Math.max(8, Math.min(92, ratio * 100))}%`;
                    this.fallbackTooltip.style.display = 'block';
                } else {
                    this.fallbackTooltip.style.display = 'none';
                }
            }
        }

        // =====================================================================
        // Render 1:1 Official Segmented Bar + Bottom-Left Control + Sidebar Card
        // =====================================================================
        clearRenderedBar() {
            this.stopRaf();
            clearTimeout(this.hoverCloseTimer);
            this.menuPinned = false;

            if (this.playerContainer) {
                this.playerContainer.classList.remove('bps-custom-active');
            }
            if (document.documentElement) {
                document.documentElement.classList.remove('bps-page-custom-active');
            }
            if (this.ctrlBottomLeft && this.addedViewpointLeftClass) {
                this.ctrlBottomLeft.classList.remove('bpx-player-control-bottom-left-viewpoint');
                this.addedViewpointLeftClass = false;
            }
            if (this.scheduleWrap) {
                this.scheduleWrap.remove();
                this.scheduleWrap = null;
            }
            if (this.shadowWrap) {
                this.shadowWrap.remove();
                this.shadowWrap = null;
            }
            if (this.hoverHotspot) {
                this.hoverHotspot.remove();
                this.hoverHotspot = null;
            }
            if (this.fallbackTooltip) {
                this.fallbackTooltip.remove();
                this.fallbackTooltip = null;
            }
            if (this.chapterCtrl) {
                this.chapterCtrl.remove();
                this.chapterCtrl = null;
            }
            this.removeSidebarCard();

            this.mainSegNodes = [];
            this.shadowSegNodes = [];
            this.chapterItemEls = [];
            this.sidebarItemEls = [];
            this.chapters = [];
            this.tracks = [];
            this.hoveredTrackIndex = -1;
            this.lastActiveChapterIndex = -2;
            this.updateManageButtonState();
        }

        renderAll() {
            this.updateManageButtonState();

            if (!this.playerContainer || !this.progressBar) return;

            if (!this.isCustomActive()) {
                this.clearRenderedBar();
                return;
            }

            const duration = this.getVideoDuration();
            if (duration <= 0) return;

            const { chapters, tracks, gapPercent } = buildTimelineTracks(this.record.segments, duration);
            if (tracks.length === 0) {
                this.clearRenderedBar();
                return;
            }

            const keepSidebarOpen = this.sidebarOpen;
            this.clearRenderedBar();
            this.lastDuration = duration;
            this.chapters = chapters;
            this.tracks = tracks;
            this.gapPercent = gapPercent;

            // Activate CSS takeover
            this.playerContainer.classList.add('bps-custom-active');
            if (document.documentElement) {
                document.documentElement.classList.add('bps-page-custom-active');
            }

            // 1. Main segmented progress bar (official classes, placed right beside native schedule-wrap, under thumb & popup)
            this.scheduleWrap = el('div', { className: 'bpx-player-progress-schedule-wrap bps-schedule-wrap' });
            this.mainSegNodes = this.buildSegmentElements(this.scheduleWrap, tracks, gapPercent, true);
            const nativeSchedule = this.progressBar.querySelector('.bpx-player-progress-schedule-wrap:not(.bps-schedule-wrap)');
            if (nativeSchedule && nativeSchedule.nextSibling) {
                this.progressBar.insertBefore(this.scheduleWrap, nativeSchedule.nextSibling);
            } else {
                this.progressBar.insertBefore(this.scheduleWrap, this.progressBar.firstChild);
            }

            // 2. Shadow (auto-hidden 2px) segmented progress bar
            if (this.shadowArea) {
                this.shadowWrap = el('div', { className: 'bpx-player-shadow-progress-schedule-wrap bps-shadow-wrap' });
                this.shadowSegNodes = this.buildSegmentElements(this.shadowWrap, tracks, gapPercent, false);
                this.shadowArea.appendChild(this.shadowWrap);
            }

            // 3. Official hover hotspot inside native .bpx-player-progress-popup
            if (this.progressPopup) {
                this.hoverHotspot = el('div', { className: 'bpx-player-progress-hotspot bps-hotspot' });
                this.progressPopup.appendChild(this.hoverHotspot);
            } else if (this.progressWrap) {
                this.fallbackTooltip = el('div', { className: 'bps-fallback-tooltip' });
                this.progressWrap.appendChild(this.fallbackTooltip);
            }

            // 4. Official bottom-left chapter button & hover dropdown menu
            this.renderChapterControl();

            // 5. Re-open right-sidebar card if it was open
            if (keepSidebarOpen) {
                this.openSidebarCard();
            }

            // 6. Sync playback progress immediately
            this.updatePlaybackProgress();
            if (this.media && !this.media.paused && !this.media.ended) {
                this.startRaf();
            }
        }

        buildSegmentElements(parentEl, tracks, gapPercent, includePadding) {
            const nodes = [];
            for (let i = 0; i < tracks.length; i++) {
                const track = tracks[i];
                const segClasses = ['bpx-player-progress-schedule', 'bpx-player-progress-schedule-segment'];
                if (track.isFiller) segClasses.push('bps-seg-filler');

                const bufferEl = el('div', { className: 'bpx-player-progress-schedule-buffer' });
                const currentEl = el('div', { className: 'bpx-player-progress-schedule-current' });
                if (track.color) {
                    currentEl.style.backgroundColor = track.color;
                }
                const textEl = el('div', {
                    className: 'bpx-player-progress-schedule-text',
                    text: !includePadding && !track.isFiller ? track.title : ''
                });

                const children = [];
                if (includePadding) {
                    children.push(el('div', { className: 'bpx-player-progress-schedule-padding' }));
                }
                children.push(bufferEl, currentEl, textEl);

                const segEl = el(
                    'div',
                    {
                        className: segClasses.join(' '),
                        style: {
                            width: `${track.widthPct}%`,
                            left: `${track.leftPct}%`,
                            marginRight: `${gapPercent}%`
                        }
                    },
                    children
                );

                parentEl.appendChild(segEl);
                nodes.push({ segEl, bufferEl, currentEl, track });
            }
            return nodes;
        }

        renderChapterControl() {
            if (!this.ctrlBottomLeft) return;

            if (!this.ctrlBottomLeft.classList.contains('bpx-player-control-bottom-left-viewpoint')) {
                this.ctrlBottomLeft.classList.add('bpx-player-control-bottom-left-viewpoint');
                this.addedViewpointLeftClass = true;
            }

            this.chapterTriggerLabel = el('span', {
                className: 'bpx-player-ctrl-viewpoint-text',
                text: '章节'
            });

            const iconSpan = el('span', { className: 'bpx-player-ctrl-viewpoint-icon' }, [
                createOfficialSvgIcon(OFFICIAL_SVGS.viewpointChevronRight, '0 0 16 16')
            ]);

            this.chapterMenuList = el('ul', { className: 'bpx-player-ctrl-viewpoint-menu' });
            this.chapterItemEls = [];

            for (const ch of this.chapters) {
                const tooltipParts = [`${formatSeconds(ch.from)}-${formatSeconds(ch.to)}`, ch.title];
                if (ch.desc) tooltipParts.push(ch.desc);

                const contentSpan = el('span', {
                    className: 'bpx-player-ctrl-viewpoint-menu-item-content',
                    text: ch.title,
                    dataset: { time: String(ch.from) }
                });

                const li = el(
                    'li',
                    {
                        className: 'bpx-player-ctrl-viewpoint-menu-item',
                        title: tooltipParts.join(' · '),
                        dataset: { time: String(ch.from) },
                        onMousedown: (e) => e.stopPropagation(),
                        onClick: (e) => {
                            e.stopPropagation();
                            this.seekTo(ch.from);
                            this.menuPinned = false;
                            this.chapterCtrl.classList.remove('bpx-state-show');
                        }
                    },
                    [contentSpan]
                );

                this.chapterMenuList.appendChild(li);
                this.chapterItemEls.push(li);
            }

            this.chapterMenuWrap = el(
                'div',
                {
                    className: 'bpx-player-ctrl-viewpoint-menu-wrap',
                    onMousedown: (e) => e.stopPropagation(),
                    onClick: (e) => e.stopPropagation(),
                    onWheel: (e) => e.stopPropagation()
                },
                [this.chapterMenuList]
            );

            const contentDiv = el(
                'div',
                {
                    className: 'bpx-player-ctrl-viewpoint-content',
                    onMousedown: (e) => e.stopPropagation(),
                    onClick: (e) => {
                        e.stopPropagation();
                        this.handleViewpointTriggerClick();
                    }
                },
                [this.chapterTriggerLabel, iconSpan, this.chapterMenuWrap]
            );

            const innerDiv = el('div', { className: 'bpx-player-ctrl-viewpoint-inner' }, [contentDiv]);

            this.chapterCtrl = el(
                'div',
                {
                    className: 'bpx-player-ctrl-btn bpx-player-ctrl-viewpoint bps-viewpoint-ctrl',
                    onMouseenter: () => {
                        clearTimeout(this.hoverCloseTimer);
                        this.chapterCtrl.classList.add('bpx-state-show');
                        this.scrollActiveChapterIntoView();
                    },
                    onMouseleave: () => {
                        if (this.menuPinned) return;
                        clearTimeout(this.hoverCloseTimer);
                        this.hoverCloseTimer = setTimeout(() => {
                            if (this.chapterCtrl && !this.menuPinned) {
                                this.chapterCtrl.classList.remove('bpx-state-show');
                            }
                        }, CONFIG.HOVER_CLOSE_DELAY_MS);
                    }
                },
                [innerDiv]
            );

            // Append as LAST child of .bpx-player-control-bottom-left (exact official position)
            this.ctrlBottomLeft.appendChild(this.chapterCtrl);
        }

        canShowSidebarCard() {
            const screenMode = this.playerContainer?.getAttribute('data-screen') || 'normal';
            if (screenMode === 'full' || screenMode === 'web' || document.fullscreenElement) {
                return false;
            }
            const mount = this.findSidebarMount();
            if (!mount) return false;
            const rect = mount.getBoundingClientRect();
            return rect.width > 120;
        }

        findSidebarMount() {
            return (
                document.querySelector(CONFIG.SELECTORS.sidebarMount) ||
                document.querySelector(CONFIG.SELECTORS.sidebarFallback)
            );
        }

        handleViewpointTriggerClick() {
            if (this.canShowSidebarCard()) {
                if (this.sidebarOpen) {
                    this.closeSidebarCard();
                } else {
                    this.openSidebarCard();
                }
                return;
            }

            // In fullscreen / web-fullscreen / narrow layouts, toggle pinned dropdown menu
            this.menuPinned = !this.menuPinned;
            if (this.chapterCtrl) {
                this.chapterCtrl.classList.toggle('bpx-state-show', this.menuPinned);
                if (this.menuPinned) this.scrollActiveChapterIntoView();
            }
        }

        openSidebarCard() {
            const mount = this.findSidebarMount();
            if (!mount || this.chapters.length === 0) return;

            this.removeSidebarCard();
            this.sidebarOpen = true;
            this.sidebarItemEls = [];

            const closeBtn = el(
                'span',
                {
                    className: 'bpx-player-viewpoint-header-close',
                    title: '关闭章节列表',
                    dataset: { action: 'close' },
                    onClick: (e) => {
                        e.stopPropagation();
                        this.closeSidebarCard();
                    }
                },
                [createOfficialSvgIcon(OFFICIAL_SVGS.sidebarClose, '0 0 16 16')]
            );

            const manageShortcut = el('span', {
                className: 'bpx-player-viewpoint-header-manage',
                text: '管理 JSON',
                title: '打开个人分段管理面板',
                onClick: (e) => {
                    e.stopPropagation();
                    this.openModal('import');
                }
            });

            const header = el('div', { className: 'bpx-player-viewpoint-header' }, [
                el('span', { className: 'bpx-player-viewpoint-header-text', text: '章节' }),
                manageShortcut,
                closeBtn
            ]);

            const menuUl = el('ul', { className: 'bpx-player-viewpoint-menu' });

            for (let i = 0; i < this.chapters.length; i++) {
                const ch = this.chapters[i];
                let coverEl;
                if (ch.imgUrl) {
                    const img = el('img', { src: ch.imgUrl, alt: ch.title, loading: 'lazy' });
                    coverEl = el('div', { className: 'bpx-player-viewpoint-menu-item-cover' }, [img]);
                } else {
                    coverEl = el(
                        'div',
                        { className: 'bpx-player-viewpoint-menu-item-cover bps-cover-placeholder' },
                        [
                            el('span', {
                                className: 'bps-cover-placeholder-index',
                                text: `P${String(i + 1).padStart(2, '0')}`
                            }),
                            el('span', {
                                className: 'bps-cover-placeholder-time',
                                text: formatSeconds(ch.from)
                            })
                        ]
                    );
                }

                const activeGif = el('span', { className: 'bpx-player-viewpoint-menu-item-active' });
                const contentEl = el('div', { className: 'bpx-player-viewpoint-menu-item-content' }, [
                    activeGif,
                    ch.title
                ]);
                const timeEl = el('div', {
                    className: 'bpx-player-viewpoint-menu-item-time',
                    text: `${formatSeconds(ch.from)}-${formatSeconds(ch.to)}`
                });
                const infoEl = el('div', { className: 'bpx-player-viewpoint-menu-item-info' }, [
                    contentEl,
                    timeEl
                ]);

                const li = el(
                    'li',
                    {
                        className: 'bpx-player-viewpoint-menu-item',
                        title: ch.desc ? `${ch.title} — ${ch.desc}` : ch.title,
                        dataset: { from: String(ch.from), type: '2', action: 'seek' },
                        onClick: (e) => {
                            e.stopPropagation();
                            this.seekTo(ch.from);
                        }
                    },
                    [coverEl, infoEl]
                );

                menuUl.appendChild(li);
                this.sidebarItemEls.push(li);
            }

            const bodyDiv = el('div', { className: 'bpx-player-viewpoint-body' }, [menuUl]);

            this.sidebarCard = el(
                'div',
                {
                    className: 'bpx-player-viewpoint bps-sidebar-viewpoint',
                    style: { height: 'auto' },
                    dataset: { revision: '1' },
                    fold: 'true'
                },
                [header, bodyDiv]
            );

            mount.appendChild(this.sidebarCard);

            // Sync current active state onto freshly mounted sidebar items
            if (this.lastActiveChapterIndex >= 0 && this.sidebarItemEls[this.lastActiveChapterIndex]) {
                this.sidebarItemEls[this.lastActiveChapterIndex].classList.add('bpx-state-active');
            }
        }

        closeSidebarCard() {
            this.sidebarOpen = false;
            this.removeSidebarCard();
        }

        removeSidebarCard() {
            if (this.sidebarCard) {
                this.sidebarCard.remove();
                this.sidebarCard = null;
            }
            this.sidebarItemEls = [];
        }

        scrollActiveChapterIntoView() {
            if (this.lastActiveChapterIndex >= 0 && this.chapterItemEls[this.lastActiveChapterIndex]) {
                this.chapterItemEls[this.lastActiveChapterIndex].scrollIntoView({ block: 'nearest' });
            }
        }

        jumpRelativeChapter(delta) {
            if (!this.chapters.length) return;
            const now = this.getCurrentTime();
            let targetIndex = 0;

            if (delta < 0) {
                let curIdx = -1;
                for (let i = 0; i < this.chapters.length; i++) {
                    if (now >= this.chapters[i].from) curIdx = i;
                }
                if (curIdx < 0) {
                    targetIndex = 0;
                } else if (now - this.chapters[curIdx].from > 2.5) {
                    targetIndex = curIdx;
                } else {
                    targetIndex = Math.max(0, curIdx - 1);
                }
            } else {
                const nextIdx = this.chapters.findIndex((c) => c.from > now + 0.5);
                targetIndex = nextIdx >= 0 ? nextIdx : this.chapters.length - 1;
            }

            const target = this.chapters[targetIndex];
            if (target) {
                this.seekTo(target.from);
                showToast(`已跳转章节：${target.title} (${formatSeconds(target.from)})`);
            }
        }

        // =====================================================================
        // Per-Frame Progress & Buffer Sync
        // =====================================================================
        startRaf() {
            if (this.rafId || !this.isCustomActive() || this.mainSegNodes.length === 0) return;
            const tick = () => {
                if (!this.isCustomActive() || !this.media || this.media.paused || this.media.ended || document.hidden) {
                    this.rafId = 0;
                    return;
                }
                this.updatePlaybackProgress();
                this.rafId = requestAnimationFrame(tick);
            };
            this.rafId = requestAnimationFrame(tick);
        }

        stopRaf() {
            if (this.rafId) {
                cancelAnimationFrame(this.rafId);
                this.rafId = 0;
            }
        }

        getBufferedEnd(currentTime) {
            if (!this.media || !this.media.buffered || this.media.buffered.length === 0) return 0;
            let bestEnd = 0;
            for (let i = 0; i < this.media.buffered.length; i++) {
                const start = this.media.buffered.start(i);
                const end = this.media.buffered.end(i);
                if (currentTime >= start - 0.5 && currentTime <= end + 0.5) {
                    return end;
                }
                if (end > bestEnd) bestEnd = end;
            }
            return bestEnd;
        }

        updatePlaybackProgress() {
            if (!this.isCustomActive() || this.tracks.length === 0) return;
            const now = this.getCurrentTime();
            const bufferedEnd = this.getBufferedEnd(now);

            const updateList = (nodes) => {
                for (let i = 0; i < nodes.length; i++) {
                    const { bufferEl, currentEl, track } = nodes[i];
                    const span = track.to - track.from;
                    if (span <= 0) continue;

                    const playRatio = Math.max(0, Math.min(1, (now - track.from) / span));
                    const bufRatio = Math.max(0, Math.min(1, (bufferedEnd - track.from) / span));

                    currentEl.style.transform = `scaleX(${playRatio})`;
                    bufferEl.style.transform = `scaleX(${bufRatio})`;
                }
            };

            updateList(this.mainSegNodes);
            if (this.shadowSegNodes.length > 0) {
                updateList(this.shadowSegNodes);
            }

            // Update bottom-left chapter label, hover menu & right-sidebar active state
            const activeCh = findChapterAtTime(this.chapters, now);
            const activeIdx = activeCh ? activeCh.index : -1;
            if (activeIdx !== this.lastActiveChapterIndex) {
                if (this.lastActiveChapterIndex >= 0) {
                    if (this.chapterItemEls[this.lastActiveChapterIndex]) {
                        this.chapterItemEls[this.lastActiveChapterIndex].classList.remove('bpx-state-active');
                    }
                    if (this.sidebarItemEls[this.lastActiveChapterIndex]) {
                        this.sidebarItemEls[this.lastActiveChapterIndex].classList.remove('bpx-state-active');
                    }
                }
                this.lastActiveChapterIndex = activeIdx;

                if (activeCh) {
                    if (this.chapterTriggerLabel) {
                        this.chapterTriggerLabel.textContent = `章节 ·${activeCh.title}`;
                    }
                    if (this.chapterItemEls[activeIdx]) {
                        this.chapterItemEls[activeIdx].classList.add('bpx-state-active');
                    }
                    if (this.sidebarItemEls[activeIdx]) {
                        this.sidebarItemEls[activeIdx].classList.add('bpx-state-active');
                    }
                } else {
                    if (this.chapterTriggerLabel) {
                        this.chapterTriggerLabel.textContent = '章节';
                    }
                }
            }
        }

        // =====================================================================
        // Official Bilibili Segments Detection & Extraction (API + DOM fallback)
        // =====================================================================
        extractOfficialSegmentsFromDom() {
            const duration = this.getVideoDuration();
            const mapByFrom = new Map();

            // 1. Native in-player dropdown items (always mounted when official chapters exist, even if hidden by CSS)
            const menuItems = document.querySelectorAll(
                '.bpx-player-ctrl-viewpoint:not(.bps-viewpoint-ctrl) .bpx-player-ctrl-viewpoint-menu-item'
            );
            for (const li of menuItems) {
                const fromSec = parseTimeToSeconds(li.getAttribute('data-time'));
                const contentEl = li.querySelector('.bpx-player-ctrl-viewpoint-menu-item-content');
                const title = (contentEl ? contentEl.textContent : li.textContent || '').trim();
                if (fromSec === null || !title) continue;
                mapByFrom.set(fromSec, { from: fromSec, title });
            }

            // 2. Native right-sidebar card items (if mounted, also provides exact end time & cover imgUrl)
            const sidebarItems = document.querySelectorAll(
                '.bpx-player-viewpoint:not(.bps-sidebar-viewpoint) .bpx-player-viewpoint-menu-item'
            );
            for (const li of sidebarItems) {
                const fromSec = parseTimeToSeconds(li.getAttribute('data-from'));
                const contentEl = li.querySelector('.bpx-player-viewpoint-menu-item-content');
                const title = (contentEl ? contentEl.textContent : '').trim();
                if (fromSec === null || !title) continue;

                const seg = mapByFrom.get(fromSec) || { from: fromSec, title };
                seg.title = title;

                const timeEl = li.querySelector('.bpx-player-viewpoint-menu-item-time');
                if (timeEl && timeEl.textContent) {
                    const rangeParts = timeEl.textContent.trim().split('-');
                    if (rangeParts.length === 2) {
                        const toSec = parseTimeToSeconds(rangeParts[1]);
                        if (toSec !== null && toSec > fromSec) seg.to = toSec;
                    }
                }

                const imgEl = li.querySelector('.bpx-player-viewpoint-menu-item-cover img');
                if (imgEl) {
                    const safeImg = sanitizeImageUrl(imgEl.getAttribute('src') || imgEl.src || '');
                    if (safeImg) seg.imgUrl = safeImg;
                }
                mapByFrom.set(fromSec, seg);
            }

            const list = [...mapByFrom.values()].sort((a, b) => a.from - b.from);
            for (let i = 0; i < list.length; i++) {
                if (!Number.isFinite(list[i].to)) {
                    const nextFrom = i + 1 < list.length ? list[i + 1].from : duration;
                    if (Number.isFinite(nextFrom) && nextFrom > list[i].from) {
                        list[i].to = nextFrom;
                    }
                }
            }
            return list;
        }

        hasOfficialSegmentsInDom() {
            return this.extractOfficialSegmentsFromDom().length > 0;
        }

        async fetchOfficialSegments() {
            if (!this.identity) return [];
            const cacheKey = this.identity.key;
            if (this.officialCache.has(cacheKey)) {
                return this.officialCache.get(cacheKey);
            }

            // Try official Bilibili same-site API first for full metadata (exact from/to + cover imgUrl)
            if (typeof fetch === 'function' && /^BV[0-9A-Za-z]+$/.test(this.identity.bvid || '')) {
                try {
                    const bvid = encodeURIComponent(this.identity.bvid);
                    const viewResp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
                        credentials: 'include'
                    });
                    if (viewResp.ok) {
                        const viewJson = await viewResp.json();
                        if (viewJson && viewJson.code === 0 && viewJson.data) {
                            const pages = Array.isArray(viewJson.data.pages) ? viewJson.data.pages : [];
                            const matchedPage =
                                pages.find((p) => Number(p.page) === this.identity.page) ||
                                pages[this.identity.page - 1];
                            const cid = matchedPage?.cid || viewJson.data.cid;
                            if (cid) {
                                const playerResp = await fetch(
                                    `https://api.bilibili.com/x/player/v2?bvid=${bvid}&cid=${encodeURIComponent(String(cid))}`,
                                    { credentials: 'include' }
                                );
                                if (playerResp.ok) {
                                    const playerJson = await playerResp.json();
                                    const normalized = normalizeOfficialViewPoints(playerJson?.data?.view_points);
                                    if (normalized.length > 0) {
                                        this.officialCache.set(cacheKey, normalized);
                                        return normalized;
                                    }
                                }
                            }
                        }
                    }
                } catch (err) {
                    console.warn('[BPS] Official viewpoints API fetch failed, falling back to DOM:', err);
                }
            }

            // Fallback to native DOM extraction (instant, works for bangumi/cheese/offline)
            const domSegments = this.extractOfficialSegmentsFromDom();
            if (domSegments.length > 0) {
                this.officialCache.set(cacheKey, domSegments);
            }
            return domSegments;
        }

        async exportOfficialJson() {
            if (!this.identity) {
                showToast('未识别到当前视频');
                return false;
            }
            const segments = await this.fetchOfficialSegments();
            if (!segments.length) {
                showToast('当前视频没有检测到自带官方分段');
                return false;
            }
            const content = buildExportJson(this.identity, getCurrentVideoTitle(), segments, {
                source: 'bilibili-official'
            });
            const safeName = `${this.identity.bvid}${this.identity.page > 1 ? `_p${this.identity.page}` : ''}_official_segments.json`;
            downloadTextFile(safeName, content);
            showToast(`已导出官方分段 JSON（共 ${segments.length} 段）：${safeName}`);
            return true;
        }

        // =====================================================================
        // Actions: Save / Toggle / Delete / Export
        // =====================================================================
        async saveSegmentsForCurrentVideo(segments) {
            if (!this.identity) return false;
            const record = {
                bvid: this.identity.bvid,
                page: this.identity.page,
                videoKey: this.identity.key,
                canonicalUrl: this.identity.canonicalUrl,
                title: getCurrentVideoTitle(),
                enabled: true,
                segments,
                updatedAt: Date.now()
            };
            const ok = await Storage.saveVideoRecord(this.identity.key, record);
            if (ok) {
                this.record = record;
                this.renderAll();
                showToast(`已应用个人分段进度条（共 ${segments.length} 段）`);
            }
            return ok;
        }

        async toggleCurrentEnabled(forceState = null) {
            if (!this.identity || !this.record || !this.record.segments?.length) {
                showToast('当前视频还没有上传个人分段 JSON');
                return;
            }
            const nextEnabled = forceState !== null ? Boolean(forceState) : this.record.enabled === false;
            this.record = { ...this.record, enabled: nextEnabled, updatedAt: Date.now() };
            await Storage.saveVideoRecord(this.identity.key, this.record);
            this.renderAll();
            showToast(nextEnabled ? '已启用个人分段进度条' : '已切换回原版进度条');
        }

        async clearCurrentVideoSegments() {
            if (!this.identity) return;
            await Storage.deleteVideoRecord(this.identity.key);
            this.record = null;
            this.sidebarOpen = false;
            this.clearRenderedBar();
            showToast('已清除当前视频的个人分段');
        }

        exportCurrentJson() {
            if (!this.identity || !this.record || !this.record.segments?.length) {
                showToast('当前视频暂无可导出的个人分段');
                return;
            }
            const content = buildExportJson(this.identity, this.record.title || getCurrentVideoTitle(), this.record.segments);
            const safeName = `${this.identity.bvid}${this.identity.page > 1 ? `_p${this.identity.page}` : ''}_segments.json`;
            downloadTextFile(safeName, content);
            showToast(`已导出 ${safeName}`);
        }

        // =====================================================================
        // Modal UI (Upload JSON / Current Segments / Saved Videos Manager)
        // =====================================================================
        closeModal() {
            if (this.modalBackdrop) {
                this.modalBackdrop.remove();
                this.modalBackdrop = null;
            }
        }

        openModal(initialTab = 'import') {
            this.closeModal();

            const mountRoot = document.fullscreenElement || document.body;
            if (!mountRoot) return;

            let editorText = this.record && this.record.segments?.length
                ? buildExportJson(this.identity, this.record.title || getCurrentVideoTitle(), this.record.segments)
                : '';

            const backdrop = el('div', {
                className: 'bps-modal-backdrop',
                onClick: (e) => {
                    if (e.target === backdrop) this.closeModal();
                }
            });

            const stopKeyLeak = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.closeModal();
                    return;
                }
                e.stopPropagation();
            };

            const modal = el('div', {
                className: 'bps-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': '个人分段进度条管理',
                onKeydown: stopKeyLeak,
                onKeyup: (e) => e.stopPropagation(),
                onKeypress: (e) => e.stopPropagation()
            });

            const dur = this.getVideoDuration();
            const badgeText = this.identity
                ? `${this.identity.label}${dur > 0 ? ` · ${formatSeconds(dur)}` : ''}`
                : '未识别视频';

            const enableCheckbox = el('input', {
                type: 'checkbox',
                className: 'bps-switch-input',
                onChange: async () => {
                    await this.toggleCurrentEnabled(enableCheckbox.checked);
                    syncEnableSwitch();
                }
            });
            const enableWrap = el('label', { className: 'bps-switch-label' }, [
                enableCheckbox,
                el('span', { text: '启用个人分段' })
            ]);

            const syncEnableSwitch = () => {
                const hasData = Boolean(this.record && this.record.segments?.length);
                enableWrap.style.display = hasData ? 'inline-flex' : 'none';
                enableCheckbox.checked = this.isCustomActive();
            };
            syncEnableSwitch();

            const header = el('div', { className: 'bps-modal-header' }, [
                el('div', { className: 'bps-modal-title-group' }, [
                    createLogoSvg(22),
                    el('h3', { className: 'bps-modal-title', text: '个人分段进度条' }),
                    el('span', { className: 'bps-video-badge', text: badgeText })
                ]),
                el('div', { className: 'bps-modal-header-right' }, [
                    enableWrap,
                    el('button', {
                        type: 'button',
                        className: 'bps-modal-close',
                        text: '×',
                        title: '关闭 (Esc)',
                        onClick: () => this.closeModal()
                    })
                ])
            ]);

            const tabDefs = [
                { id: 'import', label: '上传 / 编辑 JSON' },
                { id: 'current', label: '当前视频分段' },
                { id: 'saved', label: '已保存视频' }
            ];
            const tabButtons = {};
            const tabsBar = el('div', { className: 'bps-tabs' });
            const body = el('div', { className: 'bps-modal-body' });
            const footer = el('div', { className: 'bps-modal-footer' });

            const switchTab = async (tabId) => {
                for (const [id, btn] of Object.entries(tabButtons)) {
                    btn.classList.toggle('bps-tab-active', id === tabId);
                }
                body.textContent = '';
                footer.textContent = '';
                syncEnableSwitch();

                if (tabId === 'import') {
                    renderImportTab();
                } else if (tabId === 'current') {
                    renderCurrentTab();
                } else {
                    await renderSavedTab();
                }
            };

            for (const t of tabDefs) {
                const btn = el('button', {
                    type: 'button',
                    className: 'bps-tab',
                    text: t.label,
                    onClick: () => switchTab(t.id)
                });
                tabButtons[t.id] = btn;
                tabsBar.appendChild(btn);
            }

            // ---- Tab 1: Upload / Edit JSON ----
            const renderImportTab = () => {
                const fileInput = el('input', {
                    type: 'file',
                    accept: '.json,application/json',
                    style: { display: 'none' }
                });

                const statusBox = el('div', { className: 'bps-status-box', style: { display: 'none' } });
                const previewWrap = el('div', { className: 'bps-list' });
                const textarea = el('textarea', {
                    className: 'bps-textarea',
                    placeholder: '拖入或上传 .json 文件，也可以直接粘贴 JSON。\n\n示例：\n[\n  { "time": "00:00", "title": "开头" },\n  { "time": "01:57", "title": "分段章节的效果" },\n  { "time": "04:17", "title": "为什么要使用分段章节" }\n]'
                });
                textarea.value = editorText;

                let lastValidResult = null;

                const validateAndPreview = () => {
                    editorText = textarea.value;
                    previewWrap.textContent = '';
                    lastValidResult = null;

                    if (!editorText.trim()) {
                        statusBox.style.display = 'none';
                        return;
                    }

                    const result = parseSegmentsJson(editorText, this.identity, this.getVideoDuration());
                    statusBox.style.display = 'block';
                    statusBox.textContent = '';

                    if (!result.ok) {
                        statusBox.className = 'bps-status-box bps-status-err';
                        statusBox.textContent = `❌ ${result.error}`;
                        return;
                    }

                    lastValidResult = result;
                    const hasWarn = result.warnings.length > 0;
                    statusBox.className = `bps-status-box ${hasWarn ? 'bps-status-warn' : 'bps-status-ok'}`;
                    statusBox.appendChild(
                        el('div', { text: `✓ 校验通过：共识别 ${result.segments.length} 个分段` })
                    );
                    for (const w of result.warnings) {
                        statusBox.appendChild(el('div', { text: `⚠ ${w}`, style: { marginTop: '3px' } }));
                    }

                    const durNow = this.getVideoDuration();
                    const previewChapters = durNow > 0
                        ? buildTimelineTracks(result.segments, durNow).chapters
                        : result.segments.map((s, i) => ({
                            index: i,
                            from: s.from,
                            to: s.to ?? (result.segments[i + 1]?.from ?? null),
                            title: s.title,
                            desc: s.desc || '',
                            color: s.color || ''
                        }));

                    const maxShow = 6;
                    for (const ch of previewChapters.slice(0, maxShow)) {
                        const rangeText = Number.isFinite(ch.to)
                            ? `${formatSeconds(ch.from)} - ${formatSeconds(ch.to)}`
                            : `${formatSeconds(ch.from)} - 结尾`;
                        previewWrap.appendChild(
                            el('div', { className: 'bps-list-row', style: { padding: '6px 10px' } }, [
                                el('div', { className: 'bps-list-row-left' }, [
                                    el('div', { className: 'bps-list-row-title' }, [
                                        el('span', {
                                            className: 'bps-color-dot',
                                            style: { backgroundColor: ch.color || 'var(--bpx-primary-color, #00aeec)' }
                                        }),
                                        el('span', { text: ch.title })
                                    ])
                                ]),
                                el('span', { className: 'bps-list-row-sub', text: rangeText })
                            ])
                        );
                    }
                    if (previewChapters.length > maxShow) {
                        previewWrap.appendChild(
                            el('div', {
                                className: 'bps-list-row-sub',
                                style: { textAlign: 'center', padding: '2px 0' },
                                text: `... 其余 ${previewChapters.length - maxShow} 个分段将在应用后全部显示`
                            })
                        );
                    }
                };

                const readJsonFile = (file) => {
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                        textarea.value = typeof reader.result === 'string' ? reader.result : '';
                        validateAndPreview();
                        if (lastValidResult) {
                            showToast(`已读取文件：${file.name}（${lastValidResult.segments.length} 段），点击“应用到当前视频”生效`);
                        }
                    };
                    reader.onerror = () => {
                        statusBox.style.display = 'block';
                        statusBox.className = 'bps-status-box bps-status-err';
                        statusBox.textContent = '❌ 读取文件失败，请重试。';
                    };
                    reader.readAsText(file, 'utf-8');
                };

                fileInput.addEventListener('change', () => {
                    if (fileInput.files && fileInput.files[0]) {
                        readJsonFile(fileInput.files[0]);
                        fileInput.value = '';
                    }
                });

                const dropzone = el(
                    'div',
                    {
                        className: 'bps-dropzone',
                        onClick: () => fileInput.click(),
                        onDragover: (e) => {
                            e.preventDefault();
                            dropzone.classList.add('bps-dragover');
                        },
                        onDragleave: () => dropzone.classList.remove('bps-dragover'),
                        onDrop: (e) => {
                            e.preventDefault();
                            dropzone.classList.remove('bps-dragover');
                            const file = e.dataTransfer?.files?.[0];
                            if (file) readJsonFile(file);
                        }
                    },
                    [
                        el('div', { className: 'bps-dropzone-main', text: '点击选择 JSON 文件，或直接拖拽 .json 到此处' }),
                        el('div', {
                            className: 'bps-dropzone-sub',
                            text: '支持 [{time, title}]、[{from, to, content}]、B站 view_points 及可选封面/颜色/备注字段'
                        }),
                        fileInput
                    ]
                );

                const officialDomList = this.extractOfficialSegmentsFromDom();
                const hasOfficial = officialDomList.length > 0;

                const toolbar = el('div', { className: 'bps-toolbar' }, [
                    hasOfficial
                        ? el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: `载入官方分段 (${officialDomList.length}段)`,
                            title: '读取当前视频自带的官方分段到编辑器中，方便二次修改',
                            onClick: async () => {
                                const segs = await this.fetchOfficialSegments();
                                if (!segs.length) {
                                    showToast('未获取到官方分段数据');
                                    return;
                                }
                                textarea.value = buildExportJson(this.identity, getCurrentVideoTitle(), segs, {
                                    source: 'bilibili-official'
                                });
                                validateAndPreview();
                                showToast(`已载入官方分段（共 ${segs.length} 段），可编辑后应用`);
                            }
                        })
                        : null,
                    hasOfficial
                        ? el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: '导出官方分段 JSON',
                            title: '直接将当前视频自带的官方分段章节导出为 JSON 文件',
                            onClick: () => this.exportOfficialJson()
                        })
                        : null,
                    el('button', {
                        type: 'button',
                        className: 'bps-btn',
                        text: '载入示例',
                        onClick: () => {
                            textarea.value = buildSampleJson(this.identity, getCurrentVideoTitle(), this.getVideoDuration());
                            validateAndPreview();
                        }
                    }),
                    el('button', {
                        type: 'button',
                        className: 'bps-btn',
                        text: '下载示例 JSON',
                        onClick: () => {
                            const sample = buildSampleJson(this.identity, getCurrentVideoTitle(), this.getVideoDuration());
                            const name = `${this.identity ? this.identity.bvid : 'sample'}_segments_example.json`;
                            downloadTextFile(name, sample);
                        }
                    }),
                    el('button', {
                        type: 'button',
                        className: 'bps-btn',
                        text: `+ 插入当前时间 (${formatSeconds(this.getCurrentTime())})`,
                        onClick: () => {
                            const nowSec = Math.floor(this.getCurrentTime());
                            let list = [];
                            if (textarea.value.trim()) {
                                const parsed = parseSegmentsJson(textarea.value, this.identity, this.getVideoDuration());
                                if (parsed.ok) list = parsed.segments;
                            }
                            list.push({ from: nowSec, title: `分段 ${list.length + 1}` });
                            list.sort((a, b) => a.from - b.from);
                            textarea.value = buildExportJson(this.identity, getCurrentVideoTitle(), list);
                            validateAndPreview();
                        }
                    }),
                    this.record && this.record.segments?.length
                        ? el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: '导出当前 JSON',
                            onClick: () => this.exportCurrentJson()
                        })
                        : null,
                    this.record && this.record.segments?.length
                        ? el('button', {
                            type: 'button',
                            className: 'bps-btn bps-btn-danger',
                            text: '清除当前视频分段',
                            onClick: async () => {
                                await this.clearCurrentVideoSegments();
                                editorText = '';
                                textarea.value = '';
                                validateAndPreview();
                                syncEnableSwitch();
                            }
                        })
                        : null
                ]);

                textarea.addEventListener('input', validateAndPreview);

                body.appendChild(dropzone);
                body.appendChild(toolbar);
                body.appendChild(textarea);
                body.appendChild(statusBox);
                body.appendChild(previewWrap);

                validateAndPreview();

                footer.appendChild(
                    el('span', {
                        className: 'bps-footer-hint',
                        text: '分段仅保存在本地浏览器，按当前视频 BV + 分P 独立生效'
                    })
                );
                footer.appendChild(
                    el('div', { className: 'bps-list-row-actions' }, [
                        el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: '取消',
                            onClick: () => this.closeModal()
                        }),
                        el('button', {
                            type: 'button',
                            className: 'bps-btn bps-btn-primary',
                            text: '应用到当前视频',
                            onClick: async () => {
                                validateAndPreview();
                                if (!lastValidResult) {
                                    showToast('请先输入或上传格式正确的 JSON');
                                    return;
                                }
                                await this.saveSegmentsForCurrentVideo(lastValidResult.segments);
                                this.closeModal();
                            }
                        })
                    ])
                );
            };

            // ---- Tab 2: Current Video Segments ----
            const renderCurrentTab = () => {
                if (!this.record || !this.record.segments?.length) {
                    const officialList = this.extractOfficialSegmentsFromDom();
                    const actions = [
                        el('button', {
                            type: 'button',
                            className: 'bps-btn bps-btn-primary',
                            text: '去上传 JSON',
                            onClick: () => switchTab('import')
                        })
                    ];
                    if (officialList.length > 0) {
                        actions.push(
                            el('button', {
                                type: 'button',
                                className: 'bps-btn',
                                text: `导出官方分段 JSON (${officialList.length}段)`,
                                onClick: () => this.exportOfficialJson()
                            })
                        );
                    }
                    body.appendChild(
                        el('div', { className: 'bps-empty' }, [
                            el('div', {
                                text: officialList.length > 0
                                    ? `当前视频尚未添加个人分段（检测到自带官方分段 ${officialList.length} 段，可直接导出或载入编辑）。`
                                    : '当前视频尚未添加个人分段进度条。'
                            }),
                            el(
                                'div',
                                {
                                    className: 'bps-toolbar',
                                    style: { justifyContent: 'center', marginTop: '12px' }
                                },
                                actions
                            )
                        ])
                    );
                    footer.appendChild(el('span', { className: 'bps-footer-hint', text: '快捷键：Alt+[ 上一段 · Alt+] 下一段' }));
                    return;
                }

                const durNow = this.getVideoDuration();
                const listItems = durNow > 0
                    ? buildTimelineTracks(this.record.segments, durNow).chapters
                    : this.record.segments.map((s, idx) => ({
                        index: idx,
                        from: s.from,
                        to: s.to ?? null,
                        title: s.title,
                        desc: s.desc || '',
                        color: s.color || ''
                    }));

                const listEl = el('div', { className: 'bps-list' });
                for (let i = 0; i < listItems.length; i++) {
                    const ch = listItems[i];
                    const rangeText = Number.isFinite(ch.to)
                        ? `${formatSeconds(ch.from)} - ${formatSeconds(ch.to)}`
                        : formatSeconds(ch.from);
                    const subText = ch.desc ? `${rangeText} · ${ch.desc}` : rangeText;

                    listEl.appendChild(
                        el('div', { className: 'bps-list-row' }, [
                            el('div', { className: 'bps-list-row-left' }, [
                                el('div', { className: 'bps-list-row-title' }, [
                                    el('span', {
                                        className: 'bps-color-dot',
                                        style: { backgroundColor: ch.color || 'var(--bpx-primary-color, #00aeec)' }
                                    }),
                                    el('span', { text: `${i + 1}. ${ch.title}` })
                                ]),
                                el('div', { className: 'bps-list-row-sub', text: subText })
                            ]),
                            el('div', { className: 'bps-list-row-actions' }, [
                                el('button', {
                                    type: 'button',
                                    className: 'bps-btn',
                                    text: '跳转',
                                    onClick: () => {
                                        this.seekTo(ch.from);
                                        this.closeModal();
                                    }
                                })
                            ])
                        ])
                    );
                }

                body.appendChild(listEl);

                footer.appendChild(
                    el('span', { className: 'bps-footer-hint', text: '悬浮左下角“章节”预览列表 · 点击“章节”开关右侧章节卡片' })
                );
                footer.appendChild(
                    el('div', { className: 'bps-list-row-actions' }, [
                        el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: '导出 JSON',
                            onClick: () => this.exportCurrentJson()
                        }),
                        el('button', {
                            type: 'button',
                            className: 'bps-btn bps-btn-danger',
                            text: '清除',
                            onClick: async () => {
                                await this.clearCurrentVideoSegments();
                                editorText = '';
                                switchTab('current');
                            }
                        })
                    ])
                );
            };

            // ---- Tab 3: All Saved Videos & Backup/Restore ----
            const renderSavedTab = async () => {
                const records = await Storage.getAllVideoRecords();
                if (records.length === 0) {
                    body.appendChild(el('div', { className: 'bps-empty', text: '还没有任何已保存的视频分段记录。' }));
                } else {
                    const listEl = el('div', { className: 'bps-list' });
                    for (const item of records) {
                        const d = item.data;
                        const isCurrent = this.identity && item.videoKey === this.identity.key;
                        const updatedStr = d.updatedAt ? new Date(d.updatedAt).toLocaleString() : '';
                        const count = Array.isArray(d.segments) ? d.segments.length : 0;

                        listEl.appendChild(
                            el('div', { className: 'bps-list-row' }, [
                                el('div', { className: 'bps-list-row-left' }, [
                                    el('div', { className: 'bps-list-row-title' }, [
                                        el('span', { text: d.title || item.videoKey }),
                                        isCurrent
                                            ? el('span', {
                                                className: 'bps-video-badge',
                                                text: '当前',
                                                style: { padding: '0 6px', fontSize: '11px' }
                                            })
                                            : null
                                    ]),
                                    el('div', {
                                        className: 'bps-list-row-sub',
                                        text: `${item.videoKey} · ${count} 段 · ${d.enabled === false ? '已暂停' : '已启用'}${updatedStr ? ` · ${updatedStr}` : ''}`
                                    })
                                ]),
                                el('div', { className: 'bps-list-row-actions' }, [
                                    typeof d.canonicalUrl === 'string' && /^https:\/\/www\.bilibili\.com\//.test(d.canonicalUrl) && !isCurrent
                                        ? el('button', {
                                            type: 'button',
                                            className: 'bps-btn',
                                            text: '打开',
                                            onClick: () => window.open(d.canonicalUrl, '_blank', 'noopener,noreferrer')
                                        })
                                        : null,
                                    el('button', {
                                        type: 'button',
                                        className: 'bps-btn bps-btn-danger',
                                        text: '删除',
                                        onClick: async () => {
                                            await Storage.deleteVideoRecord(item.videoKey);
                                            if (isCurrent) {
                                                this.record = null;
                                                editorText = '';
                                                this.sidebarOpen = false;
                                                this.clearRenderedBar();
                                            }
                                            showToast(`已删除 ${item.videoKey} 的个人分段`);
                                            await switchTab('saved');
                                        }
                                    })
                                ])
                            ])
                        );
                    }
                    body.appendChild(listEl);
                }

                const backupInput = el('input', {
                    type: 'file',
                    accept: '.json,application/json',
                    style: { display: 'none' }
                });
                backupInput.addEventListener('change', () => {
                    const file = backupInput.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = async () => {
                        try {
                            const parsed = JSON.parse(String(reader.result || ''));
                            const videosMap = parsed?.videos && typeof parsed.videos === 'object' ? parsed.videos : parsed;
                            if (!videosMap || typeof videosMap !== 'object' || Array.isArray(videosMap)) {
                                showToast('备份文件格式无效');
                                return;
                            }
                            let importedCount = 0;
                            for (const [vidKey, entry] of Object.entries(videosMap)) {
                                const segsRaw = Array.isArray(entry) ? entry : entry?.segments;
                                if (!Array.isArray(segsRaw) || segsRaw.length === 0) continue;
                                const check = parseSegmentsJson(JSON.stringify(segsRaw));
                                if (!check.ok) continue;
                                const keyNormalized = vidKey.includes(':') ? vidKey : `${vidKey}:p1`;
                                const bvidPart = keyNormalized.split(':')[0];
                                const pMatch = keyNormalized.match(/:p(\d+)$/);
                                const pageNum = pMatch ? parseInt(pMatch[1], 10) : 1;
                                const safeCanonical = typeof entry?.canonicalUrl === 'string' && /^https:\/\/www\.bilibili\.com\//.test(entry.canonicalUrl)
                                    ? entry.canonicalUrl
                                    : (bvidPart.startsWith('BV')
                                        ? `https://www.bilibili.com/video/${bvidPart}/${pageNum > 1 ? `?p=${pageNum}` : ''}`
                                        : '');
                                await Storage.saveVideoRecord(keyNormalized, {
                                    bvid: entry?.bvid || bvidPart,
                                    page: entry?.page || pageNum,
                                    videoKey: keyNormalized,
                                    canonicalUrl: safeCanonical,
                                    title: typeof entry?.title === 'string' ? entry.title : keyNormalized,
                                    enabled: entry?.enabled !== false,
                                    segments: check.segments,
                                    updatedAt: Date.now()
                                });
                                importedCount++;
                            }
                            if (importedCount > 0) {
                                showToast(`已导入 ${importedCount} 个视频的分段配置`);
                                await this.syncForCurrentPage(true);
                                await switchTab('saved');
                            } else {
                                showToast('未在备份文件中识别到有效视频分段');
                            }
                        } catch (err) {
                            showToast(`导入备份失败：${err.message}`);
                        }
                    };
                    reader.readAsText(file, 'utf-8');
                    backupInput.value = '';
                });

                footer.appendChild(
                    el('span', { className: 'bps-footer-hint', text: `共 ${records.length} 个视频` })
                );
                footer.appendChild(
                    el('div', { className: 'bps-list-row-actions' }, [
                        backupInput,
                        el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: '导入备份',
                            onClick: () => backupInput.click()
                        }),
                        el('button', {
                            type: 'button',
                            className: 'bps-btn',
                            text: '导出全部备份',
                            onClick: async () => {
                                const all = await Storage.getAllVideoRecords();
                                if (all.length === 0) {
                                    showToast('暂无可备份的数据');
                                    return;
                                }
                                const payload = {
                                    version: 1,
                                    exportedAt: new Date().toISOString(),
                                    videos: Object.fromEntries(all.map((r) => [r.videoKey, r.data]))
                                };
                                downloadTextFile('bilibili-personal-segments-backup.json', JSON.stringify(payload, null, 2));
                                showToast(`已导出 ${all.length} 个视频的分段备份`);
                            }
                        })
                    ])
                );
            };

            modal.appendChild(header);
            modal.appendChild(tabsBar);
            modal.appendChild(body);
            modal.appendChild(footer);
            backdrop.appendChild(modal);
            mountRoot.appendChild(backdrop);
            this.modalBackdrop = backdrop;

            switchTab(initialTab);
        }
    }

    // Boot
    const controller = new BilibiliPersonalSegmentsController();
    await controller.start();
})();
