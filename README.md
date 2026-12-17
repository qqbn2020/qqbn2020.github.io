# 追剧日历 · tv-date

线上地址：https://qqbn2020.github.io

剧集更新与电影上映的静态日历站，托管在 GitHub Pages，由 GitHub Actions 定时抓取 TMDB 并重新生成整站。

## 结构

```
scripts/tmdb.js      TMDB v4 客户端（串行限速、429 退避、响应缓存）
scripts/tvmaze.js    TVMaze 客户端（排期补充源，限 20 请求/10 秒）
scripts/fetch.js     抓取 US 剧集剧集播出日期 + 美国院线电影 → data/raw.json
scripts/build.js         归一化 + 预渲染整站 → dist/（增量：保留已有页面）
scripts/snapshot-seed.js 一次性恢复工具：从线上 sitemap 抓取全部页面填充 dist/
scripts/indexnow.js      部署后向 IndexNow（Bing 等）提交本轮变更页（分批，上限 1 万/批）
scripts/check.js         构建后自检：必备产物、sitemap 对应文件、站内链接、ICS 格式
scripts/serve.js         本地预览（dist 或 dist-demo 静态服务）
dist/                    静态站 + 永久页面归档（纳入 git，增量累积，勿手动删）
assets/                  styles.css / app.js / sw.js / favicon.svg / PWA 图标 / og-cover.png
.github/workflows/       deploy.yml 定时增量构建部署 + dist 回写；keepalive.yml 防 60 天停用
site.config.json         站点名、窗口长度、归属声明
```

## 页面与功能

- **原始美国播出时间**：全站显示美国本地的播出日期与时刻——日期取来源 `air_date`（TMDB/TVMaze 的美国当地日期），时刻取 TVMaze 的 `airtime`（美东/当地墙上时间，如 `21:00`），不做任何时区换算。抓取时仍从 TVMaze 保留精确 UTC 时刻（`airstamp` → `air_at`）作为存档，但不参与显示；没有时刻的条目（如电影、流媒体未公布时间的新集）只显示日期。日历订阅（`.ics`）用浮动时间输出同样的墙上时刻，任何时区的日历都显示同一个 `HH:mm`。全站不标注时区、不加额外提醒。
- **首播 / 季终标记**：抓取时按季内集号判断首播集（E01）与季终集（当季最后一集），卡片、详情页与日历列表显示「首播」「季终」标签。
- **我的追剧** `/follow/`：收藏存于 `localStorage`（同时保存标题/链接/海报快照，作品滚出抓取窗口后仍保留并显示「暂无排期」），页面读取 `data/entries.json` 渲染个人排期（即将播出 / 暂无排期 / 已播出），支持行内取消收藏、清空收藏、导出个人 `.ics`（按 RFC 5545 折行、使用实际时长）与导出/导入收藏码。
- **全站搜索** `/search/`：读取 `data/search.json`，按中英文名、平台、类型检索，支持 `?q=` 参数。
- **详情页**：同类型推荐、分享（系统分享或复制链接）、季数信息；列表页支持类型 chips 与按播出时间 / 评分 / 名称排序。
- **外观与体验**：全站固定浅色主题（不提供暗黑模式）、移动端首屏压缩、海报不再叠加收藏按钮（收藏入口在详情页「收藏」与「只看收藏」筛选）、月历整格可点、跳转正文链接、订阅入口置于首页；首页筛选明确为「筛选本页排期」并提供全站搜索入口；平台名可点击进入对应平台页。
- **PWA**：`manifest.webmanifest` + `sw.js`，提供 192/512 PNG 与 Apple Touch 图标；`sw.js` 缓存名随构建版本更新，页面/数据 network-first，静态资源 stale-while-revalidate，离线时回退到缓存页或离线提示。
- **SEO**：每页独立 `title` / `description`（详情页含中文名、原名、平台、季数、下一次播出时间与简介摘要），详情页输出 `TVSeries` / `Movie` + `BreadcrumbList` 结构化数据，每日页输出 `ItemList`，首页 `WebSite` 带 `SearchAction`；`follow/`、`search/`、`404.html` 设为 `noindex` 且不进入 sitemap；页脚提供内链导航。详情页 `og:image` 优先使用大尺寸剧照并输出尺寸；sitemap `lastmod` 按页面内容指纹持久化，仅内容真实变化时更新。全站显示原始美国播出时间，不输出时区提示。

## 永久链接归档

详情页、每日页、月历页等 URL 一旦发布就**永久可访问**，不会随抓取窗口滚动而失效。

原理：`dist/` 本身纳入 git 并**增量构建**——每次构建不再清空它，新页面覆盖同名、新 URL 追加，旧页面原样保留；`deploy.yml` 把 `dist/` 变更提交回仓库，下次 CI checkout 便带着全部历史页。

- **sitemap 与归档解耦**：`sitemap.xml` 只列当前窗口的近期页（几百条，不会随归档无限增长）；历史页文件仍在 `dist/`、URL 照常可访问，只是不进 sitemap。这样规避了单文件 5 万 URL / 50 MB 的协议上限。
- **IndexNow 增量提交**：`build.js` 对比构建前后的页面哈希，把真正变更的 URL 写入 `dist/data/changed.txt`（部署后为 `/data/changed.txt`，该目录被 gitignore，仅随部署发布）；`indexnow.js` 优先读它，仅在文件不可用时回退 sitemap，按每批 1 万条分批提交，不再静默截断尾部。每次构建部署后都提交，不漏变更。
- **图片本地化不可省**：TMDB 图片 CDN 在中国大陆访问不稳定（实测直连超时），且历史页 HTML 固化的是本地路径，删掉会导致历史页图片失效。`build.js` 构建时镜像海报到 `dist/img/`，安装了 `sharp` 时优先转成 WebP（新页面使用 WebP；旧归档页引用的 `.jpg` 保留不删），未安装 `sharp` 时自动回落 JPEG，下载失败才回退远程 URL。
- **sitemap lastmod 与增量指纹**：`dist/data/lastmod.json` 纳入 git，记录每个 URL 的内容指纹与 lastmod；指纹会忽略页脚构建时间，因此只有真实内容变化才更新 lastmod，`changed.txt` 也只列出真实变化页（避免每轮全量 IndexNow 提交）。
- demo 构建输出到 `dist-demo/`（gitignored），绝不污染归档；本地预览用 `node scripts/serve.js 8080 dist-demo`。
- 全局文件（首页 / feed / all.ics 等）每次构建更新为最新版本；历史详情页、按日/按月页面原样保留。
- `dist/` 会持续增长（主要是图片，约每次几百 KB），这是永久链接的代价。仓库体积需留意。
- 首次接入（或归档丢失后重建）：`node scripts/snapshot-seed.js` 从当前线上站抓取种子填充 `dist/`；按 URL 下载，可重复运行、断点续传。

注意：更早（接入归档之前）就已经滚出窗口、线上已不存在的页面无法追回——永久链接从此刻的线上快照开始生效。

## 本地开发

```powershell
# 安装依赖（sharp 用于 WebP 海报与图标处理；不装也能构建，只是回落 JPEG）
npm install

# 不需要网络、不需要 key 的版式预览（写入 dist-demo，不影响归档 dist/）
node scripts/fetch.js --demo
node scripts/build.js
node scripts/check.js dist-demo       # 构建后自检
node scripts/serve.js 8080 dist-demo   # http://localhost:8080

# 走真实数据（需要能访问 api.themoviedb.org 的网络）
# 在 .env 里填 TMDB_TOKEN=...
node scripts/fetch.js
node scripts/build.js
```

本地非项目文件均已在 `.gitignore` 中忽略：`.env`（Token）、`data/`（含 `dist/data/` 运行时数据）、`dist-demo/`、`.cache/`、`.workbuddy/`（本地工作记忆）与日志文件，不会进入仓库。

## 首次发布清单

1. 新建仓库（如 `tv-date`），推送到 `main`。
2. 仓库 Settings → Secrets and variables → Actions，新增 `TMDB_TOKEN`（TMDB v4 Read Access Token）。`deploy.yml` 会先 `npm ci` 安装 `sharp`，构建后运行 `scripts/check.js` 自检，归档 push 失败时会自动 rebase 重试最多 3 次。
3. Settings → Pages → Source 选择 **GitHub Actions**。
4. Actions 页手动运行一次 `Build & Deploy`，确认抓取与部署成功。
5. 之后每天 6 次（GitHub cron 为 UTC，固定每 4 小时：UTC 00:15 / 04:15 / 08:15 / 12:15 / 16:15 / 20:15；对应美东本地时间随夏令时浮动）自动更新。

可选变量 `SITE_URL`（自定义域名时设置，用于 canonical / sitemap）；可选密钥 `LARK_WEBHOOK`（构建失败告警）。

## 抓取策略

- 剧集候选：`/tv/on_the_air`（未来 7 天）+ `/tv/airing_today` + `/tv/popular` + 不限电视网的 `discover/tv`（按播出日期窗口、美区美语，10 页）+ 按美国主要电视网（ABC/CBS/NBC/Fox/HBO/Netflix/Apple TV+/Hulu/Paramount+ with Showtime 等 31 个 network id）逐个 `discover/tv` 补充长尾。网络清单仅为补充——窗口内美剧由全局 discover 兜底，不依赖清单完整性。
- **TVMaze 补充源**（`site.config.json` → `tvmaze.enabled`，`TVMAZE_OFF=1` 可关）：对窗口内每天发一次 `/schedule?country=US`，覆盖全部美国线性频道，无电视网枚举问题。TVMaze **只提供排期证据，不产生独立条目**：通过 IMDb id 反查回 TMDB（`/find?external_source=imdb_id` + 详情页 `append_to_response=external_ids`），同一部剧最多只有一个 TMDB id 条目——已收录的剧做日期交叉校验（TMDB 日期为准，冲突记录进诊断）；TMDB 漏收的剧经完整管线（类型/国家/语言过滤照常）补录。TVMaze 排期中的重播因与 TMDB 首播日期对不上而被自然过滤，"已 Ended"重播剧会因窗口内无首播集自动落选。日期一致时把 TVMaze 的精确 UTC 时刻（`airstamp`）写入该集 `air_at` 存档、把美国本地墙上时刻（`airtime`）写入 `air_local_time` 供构建端显示。
- 只保留美国出品、英语原声的剧集；脱口秀、新闻、肥皂剧、竞猜节目（`genreBlock`）直接排除；窗口内占用超过 `maxDaysPerWindow`（默认 18）个不同日期的每日栏目剧也排除（按占用日期数而非集数判断，全季 binge 上线不受影响）。
- 逐剧取 `/tv/{id}` 与相关季度的 `/tv/{id}/season/{n}`。对非 discover 命中的剧，先用 `next_episode_to_air` / `last_episode_to_air` 预筛，避免为停播剧浪费请求；由窗口 discover 直接命中的剧**跳过预筛**——TMDB 的集指针常有滞后，不能以此否决已确认在窗口内播出的剧。季选择保留最近 3 季 + 集指针引用的季，并容忍新季缺失 `season.air_date`。窗口内（默认 今天-3 ~ 今天+42）的集保留，同一天同一部剧的多集合并成一张卡片（`S01E01–E08`）；每集同时记录 `premiere`（E01）与 `finale`（当季最后一集）。抓取窗口按美东时间计算（`site.config.json` 的 `timezone`，默认 `America/New_York`），展示同样用来源的原始美国日期与时刻，晚间美剧显示为其美国播出当日。
- 电影：`/discover/movie`（region=US，release_type=2|3）+ `/movie/now_playing` + `/movie/upcoming`。
- 请求串行、约 4 req/s（TVMaze 客户端约 2 req/s，各自独立限速），命中 429 按 `Retry-After` 退避；响应缓存默认 6 小时（CI 环境变量设为 2 小时），`actions/cache` 复用 `.cache/tmdb` 与 `.cache/tvmaze`，避免同一时段重复抓取。

## 运行诊断

每次真实抓取都会生成 `data/dropped.json`（部署后可通过 `https://<域名>/data/dropped.json` 访问），记录每部剧被过滤的确切位置，用于排查"某剧为什么没收录"：

- `candidates`：进入候选池的全部剧，含 `wh`（是否由播出窗口 discover 命中）与 `src`（候选来源列表，如 `discover:6631`、`discover:global`、`on_the_air`）。**剧不在这里 = 连候选都没进**，说明候选来源没覆盖到它。
- `tvmaze`：TVMaze 补充源的运行报告——`matched`（与已收录剧对齐数）、`validated`（日期交叉验证一致数）、`conflicts`（两源日期不一致，TMDB 为准）、`added`（从 TVMaze 补进的集）、`respectedDrops`（有排期证据但被 TMDB 管线政策性排除的剧）、`stripRolledBack`（合并后触发栏目剧守卫回滚的剧）、`unmatched`（有排期但未进入 TMDB 管线的剧）、`find`（IMDb 反查计数：`found` / `notFound`）。
- `dropped`：被过滤的剧，`stage` 取值：`candidate-cap`（热度/优先级截断）、`origin-country` / `language`（非美区非英语）、`genre-block`（类型排除）、`prefilter`（集指针预筛）、`no-episodes`（季数据为空）、`strip-days`（每日栏目剧）、`error`（请求失败）。

排查口诀：先查 `candidates` 里有没有这部剧 → 有则看它被丢在哪个 `stage` → 没有则说明候选来源缺失（新增电视网 id 或调大 `GLOBAL_WINDOW_PAGES`）。抓取日志还会输出 `candidates by source` 各来源命中计数，可直接观察某条来源通道是否失效。

## 中文优先

- 抓取时统一带 `language=zh-CN`，TMDB 有简体中文译名就显示中文标题、简介、集名与类型名；无译名时 TMDB 自动回落英文原名。
- 中文标题为主标题，英文原名在详情页与索引行里以次级样式保留（`titleAlt`），搜索框中英都能命中。
- URL slug 固定用英文原名生成，避免中文标题变化导致链接失效。
- 类型屏蔽（`genreBlock`）改按 TMDB genre id 判断：类型名会本地化，按名字比对会失效。

## 公众号推广

`site.config.json` 的 `promo` 段控制文案、二维码与开关：

```json
"promo": { "enabled": true, "label": "微信公众号", "slogan": "...", "hint": "...", "qr": "assets/wechat-qr.jpg" }
```

二维码图片放 `assets/`，构建时随资源一起拷进 `dist/`。所有页面统一在页脚右侧显示一张推广卡（二维码与文案垂直居中），页面正文里不再重复出现。

## 可调参数

- `site.config.json`：`window.back/forward`（窗口天数）、`genreBlock`（排除类型）、`maxDaysPerWindow`（栏目剧阈值，按窗口内占用的不同日期数判断，全季 binge 上线不受影响）、`feeds.rssItemDays`。
- 环境变量：`MAX_SHOWS`（候选上限，默认 280）、`GLOBAL_WINDOW_PAGES`（全局窗口 discover 页数，默认 10）、`STRIP_MAX_DAYS`（覆盖栏目剧阈值）、`TVMAZE_OFF=1`（关闭 TVMaze 补充）、`TVMAZE_GAP_MS`（TVMaze 请求间隔，默认 550）、`TMDB_GAP_MS`（请求间隔）、`TMDB_CACHE_TTL_HOURS` / `TVMAZE_CACHE_TTL_HOURS`（缓存时长，默认 6）。
- IndexNow 收录推送：key 存在 `site.config.json` 的 `indexNow.key`，构建时在站点根目录生成 `<key>.txt` 验证文件；每次部署完成后 `scripts/indexnow.js` 自动提交本轮变更的 URL（优先读 `data/changed.txt`，按每批 1 万条分批提交）。
- 仓库变量 `SITE_URL`：换成自定义域名时设置，用于 canonical / sitemap / 订阅链接。

## 许可与声明

数据与海报来自 TMDB。本产品使用 TMDB API，但未获 TMDB 认可，也不存在认证关系。
