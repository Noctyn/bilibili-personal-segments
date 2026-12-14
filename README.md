<p align="center">
  <img src="./assets/logo.svg" alt="Bilibili Personal Segments Logo" width="96" height="96" />
</p>

<h1 align="center">Bilibili Personal Segments（B站个人分段进度条）</h1>

<p align="center">
  参考 B 站官方分段章节（<a href="https://www.bilibili.com/video/BV1vL411G7N7/">BV1vL411G7N7</a>），通过油猴脚本为单个 B 站视频上传个人 JSON 文件，1:1 还原官方分段进度条与章节交互体验。
</p>

<p align="center">
  <a href="https://github.com/Noctyn/bilibili-personal-segments"><img src="https://img.shields.io/github/stars/Noctyn/bilibili-personal-segments?style=flat-square" alt="GitHub stars" /></a>
  <a href="https://github.com/Noctyn/bilibili-personal-segments"><img src="https://img.shields.io/github/last-commit/Noctyn/bilibili-personal-segments?style=flat-square" alt="GitHub last commit" /></a>
  <a href="https://github.com/Noctyn/bilibili-personal-segments/blob/main/LICENSE"><img src="https://img.shields.io/github/license/Noctyn/bilibili-personal-segments?style=flat-square" alt="MIT License" /></a>
  <a href="https://raw.githubusercontent.com/Noctyn/bilibili-personal-segments/main/bilibili-personal-segments.user.js"><img src="https://img.shields.io/badge/Install-Tampermonkey-00AEEC?style=flat-square" alt="Install Script" /></a>
</p>

---

## 功能特性

- **1:1 还原官方分段进度条**：直接复用 B 站原生 `.bpx-player-progress-schedule-segment` 类名与 `0.3%` 间隙占比公式，完整还原未悬停细条、悬停 `scaleY(1.5)`、单段 `.hover` `scaleY(1.8)`、缓冲条、自动隐藏底部细条，不破坏原版拖拽/点击跳转、缩略图预览与高能进度条。
- **官方风格悬浮预览标题**：鼠标悬停在进度条任意位置时，紧贴原生缩略图下方左对齐显示所属分段标题（`.bpx-player-progress-hotspot`）。
- **左下角「章节 ·标题 >」悬浮菜单 + 点击展开右侧栏「章节」卡片**：位于控制栏左侧末尾，**鼠标悬浮**展开官方 `210px` 深灰纯标题章节列表（`.bpx-player-ctrl-viewpoint-menu-wrap`），**点击**在右侧栏展开官方「章节」卡片（`.bpx-player-viewpoint`，自动适配 B 站浅色/深色主题，含正在播放动态音波图标与封面/时间段显示）；全屏/网页全屏模式下点击可固定展开内嵌菜单。
- **按视频独立存储**：自动按 `BV号 + 分P`（以及稍后再看/收藏列表 `?bvid=`、番剧 `ep`、课堂 `cheese`）隔离存储，切换视频自动加载对应个人分段，也可一键在「个人分段 / 原版进度条」之间切换而不丢失数据。
- **导出 / 二次编辑视频自带官方分段**：当视频本身已有 UP 主添加的官方分段章节时，自动在管理弹窗和油猴菜单提供 **「导出官方分段 JSON」** 与 **「载入官方分段」** 按钮（完整保留起止时间、标题与官方章节封面图），方便直接保存备份或在此基础上修改、补充个人注释。
- **上传 / 拖拽 / 在线编辑 / 备份**：播放器右下角新增「分段」入口，支持拖拽上传 `.json`、直接粘贴编辑、一键插入当前播放时间点、导出单视频 JSON 与全量备份恢复。
- **快捷跳转**：`Alt + [` 跳至上一分段，`Alt + ]` 跳至下一分段。

## 安装方式

1. 安装浏览器扩展 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey）。
   - **Chrome 138+ / Edge 用户注意**：需在扩展管理页开启 **「允许运行用户脚本 (Allow User Scripts)」**（旧版 Chrome/Edge 为开启右上角 **「开发者模式」**），脚本才会生效。
2. 点击直链一键安装：[bilibili-personal-segments.user.js](https://raw.githubusercontent.com/Noctyn/bilibili-personal-segments/main/bilibili-personal-segments.user.js)（或手动复制 [bilibili-personal-segments.user.js](./bilibili-personal-segments.user.js) 到 Tampermonkey 新建脚本并保存）。
3. 打开任意 B 站视频页（例如 [BV1vL411G7N7](https://www.bilibili.com/video/BV1vL411G7N7/)），点击播放器右下角控制栏的 **「分段」** 按钮即可上传 JSON。

## 支持的 JSON 格式

脚本兼容多种常见写法，时间支持 **秒数（如 `117`）** 或 **`MM:SS` / `HH:MM:SS` 字符串（如 `"01:57"`、`"01:02:30"`）**。

### 1. 最简起始时间数组（自动衔接至下一段 / 结尾）

见 [examples/simple-format.json](./examples/simple-format.json)：

```json
[
  { "time": "00:00", "title": "开场导览" },
  { "time": "01:30", "title": "核心概念讲解" },
  { "time": "05:12", "title": "实操演示", "color": "#fb7299", "desc": "重点实操环节" },
  { "time": "09:40", "title": "常见问题与总结" }
]
```

### 2. 完整区间 / 兼容 B 站官方 `view_points` 字段

见 [examples/BV1vL411G7N7.json](./examples/BV1vL411G7N7.json)：

```json
{
  "bvid": "BV1vL411G7N7",
  "segments": [
    { "from": 0, "to": 117, "content": "开头" },
    { "from": 117, "to": 257, "content": "分段章节的效果" }
  ]
}
```

### 3. 局部高光区间（未覆盖区域自动补齐中性轨道）

见 [examples/highlight-ranges.json](./examples/highlight-ranges.json)：

```json
{
  "segments": [
    { "from": "01:57", "to": "04:17", "title": "重点片段一", "color": "#00aeec" },
    { "from": "07:38", "to": "10:33", "title": "重点片段二", "color": "#fb7299" }
  ]
}
```

### 字段别名兼容说明

| 含义 | 支持字段名 | 是否必填 |
| --- | --- | --- |
| 分段数组外层 | 直接数组，或 `segments` / `chapters` / `view_points` / `viewPoints` / `points` / `items` / `data.view_points` | 必填 |
| 起始时间 | `from` / `start` / `startTime` / `start_time` / `time` / `at` / `t` | 必填 |
| 结束时间 | `to` / `end` / `endTime` / `end_time`（省略则自动衔接到下一分段或视频结尾） | 可选 |
| 分段标题 | `title` / `content` / `name` / `label` / `text` | 必填 |
| 分段备注 | `desc` / `description` / `note` | 可选 |
| 分段颜色 | `color`（支持 `#RGB`、`#RRGGBB`、`rgb(...)`、`hsl(...)`） | 可选 |
| 章节封面 | `imgUrl` / `img_url` / `cover`（右侧「章节」卡片封面图，缺省自动显示分段序号与时间） | 可选 |

## 快捷键

- `Alt + [`：跳转到当前分段开头 / 上一分段
- `Alt + ]`：跳转到下一分段
- `Esc`：关闭个人分段管理弹窗

## License

[MIT](./LICENSE)
