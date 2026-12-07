# SRC Live API v1 · 个人原始分与队伍加权分

## 认证

公开 GET 接口无需密钥。写入使用请求头：

```http
Authorization: Bearer <SRC_API_KEY>
Content-Type: application/json
```

管理路径 `/api/v1/admin/*` 使用独立的 `SRC_ADMIN_KEY`，未配置时自动生成到 `data/admin-key.txt`。管理密钥也能调用上报接口。URL 参数不接受密钥。

所有游戏端写请求显式携带 `eventId`。读请求用 `?eventId=<id>`，省略时读当前主联赛。草稿仅管理员可读。响应含 `ok`；失败含 `error`，HTTP 400 为字段或状态错误，401 为密钥错误，404 为不存在，409 为轮次、重复结果冲突或倒计时未结束，429 为限流。

## 1. 联赛与名单（管理密钥）

| 方法与路径 | 请求 / 说明 |
|---|---|
| `GET /api/v1/admin/events` | 全部联赛，包括旧版存档 |
| `POST /api/v1/admin/events` | `{"name":"SRC S02","scheduledAt":"2026-10-01T12:00:00Z"}`，返回 `event.id` |
| `GET /api/v1/admin/events/:id` | 完整事件和名单 |
| `PATCH /api/v1/admin/events/:id` | 修改 name、description、scheduledAt、streamUrl（B站直播地址）等元数据；streamUrl 可省略协议，服务端补全 https，传空字符串则前台隐藏直播按钮 |
| `POST /api/v1/admin/events/:id/import` | `{"players":[...],"mode":"merge","dryRun":true}` 或 `{"csv":"name,team\n..."}` |
| `PATCH /api/v1/admin/events/:id/players/:playerId` | 修改名字、赛前队伍、avatar、streamUrl、online |
| `DELETE /api/v1/admin/events/:id/players/:playerId` | 赛前移除选手 |
| `POST /api/v1/admin/events/:id/publish` | 至少 1 人即可发布，默认最多 32 人，三人模式最多 24 人 |
| `POST /api/v1/admin/events/:id/activate` | 设为首页主联赛 |

创建时可传 `status: "upcoming"`（即将开始，默认）、`status: "live"`（正在进行）或 `status: "ended"`（已结束，往届联赛）。upcoming / live 在开启投票后由比赛进程自动更新。所有联赛先保存为草稿，导入完整名单并发布后才向观众展示。

导入单个对象示例：`{"id":"minecraft-uuid-or-stable-id","name":"Steve","team":"红色杀手兔","avatar":"auto"}`。name 与 team 必填；省略 id 时使用小写玩家名。支持 UTF-8 CSV（含 BOM、引号）。可选 streamUrl 须为 HTTPS，avatar 为 auto/black。实时联赛导入新选手积分只能为 0 或省略；已有选手建议省略 score。名单固定最多 8 队；teamSize 默认为 4（1–32 人），可在开赛和绑定 MC 前改为 3（1–24 人），草稿可分批导入，整批校验通过后才保存。mode 为 merge 或 replace，dryRun 不写数据。

### 往届排行榜

创建 `status: "ended"` 的联赛会进入 `event.tournament.phase: "archived"`。通过上述管理导入接口的 CSV / JSON 填写选手的最终 `score`（0–10¹² 的整数，不含比赛倍率的个人分），可用选手 PATCH 接口修正。重复导入覆盖所提供的分数；省略 score 时保留已有积分，新选手默认为 0。队伍最终分通过管理赛事控制接口单独提交：`{"type":"archive-scores","teams":[{"name":"红色杀手兔","score":5000}]}`。缺少队伍分时显示待补齐。旧版个人分口径未知时保留原值并标记待核对，核对后可在同一操作传 `confirmPersonalRaw:true`。

发布后出现在前台“往届联赛”列表，展示个人与队伍最终积分榜。归档不会生成单局成绩或推定决赛冠军。往届联赛不接收游戏端上报，也不能再次开启投票或决赛；通过管理接口维护往届成绩。修改名称、游戏配置及重启服务均保留积分和已结束状态。

## 2. 开始投票（上报密钥）

```http
POST /api/v1/vote/start
```
```json
{"eventId":"EVENT_ID","round":1,"durationSeconds":60}
```

仅在赛前或局间休息开启。round 必须是下一轮（1–8），durationSeconds 为 1–3600 的整数，默认 60。至少 1 位选手即可开赛。服务端返回 `event.tournament.voting`：

```json
{"round":1,"startedAt":1790000000000,"endsAt":1790000060000}
```

时间为 Unix 毫秒。页面按 endsAt 显示倒计时，不显示票数。倒计时到零后显示“投票结束，等待结果”，不会自动选游戏。同一轮、同样时长的重复 start 不重置计时。

## 3. 推送投票结果和 logo（上报密钥）

```http
POST /api/v1/vote/result
```
```json
{
  "eventId":"EVENT_ID",
  "round":1,
  "gameId":"bunny-party",
  "logo":"/assets/games/bunny-party.png",
  "multiplier":1.5
}
```

倒计时结束后提交。由 Minecraft 游戏端决定胜出的游戏，网站不参与计票。游戏必须来自常规游戏池且未游玩过；决赛不能参与投票。logo 可为本站 `/assets/games/<id>.png` 或 HTTPS 图片地址，省略时使用本地对应图标。倍率为 1、1.5、2、2.5、3，默认 1。

同一轮的相同结果可重试，已有轮次的不同游戏、logo 或倍率返回 409。旧结果重试不会启动下一局。结果存入 `event.tournament.rounds`，通过 SSE 推送并切换至 playing。前台按 rounds 顺序显示已揭晓的游戏，其余位置显示问号。

## 4. 单局积分与结算（上报密钥）

```http
POST /api/v1/ingest
```
```json
{"eventId":"EVENT_ID","gameId":"bunny-party","mode":"set","players":[{"id":"steve","score":200},{"id":"alex","score":150}],"teams":[{"name":"红色杀手兔","rawScore":500}]}
```

gameId 必须是正在玩的游戏。用报名时的 id，或只传报名时的 name 自动匹配。score 为 0–10000000 的整数，是当前局累计的原始绝对分数；支持分批、重复提交覆盖，不重复加分。禁止 delta、replace、mode:add/max 和直接写总积分。个人总分 = 各局个人原始分之和，不乘倍率。队伍成绩独立上报，不从个人分推算。`teams` 为数组，每项包含 `name`、`rawScore`，可选 `score`。省略 `score` 时以 `Math.round(rawScore × 倍率)` 计算整队结算分；填写 `score` 时采用游戏端已含倍率的结算结果。

```http
POST /api/v1/round/complete
```
```json
{"eventId":"EVENT_ID","gameId":"bunny-party","restSeconds":90}
```

必须先提交本届所有参赛选手和参赛队伍的成绩，零分也需显式提交。完成后进入 between，八局后进入 qualification。下一轮使用新的 round，投票不能重复游戏。

### 局间休息

普通局间休息完全由游戏服务器指定 `restSeconds`，没有默认值；第 8 局后的决赛前休息同样由服务器指定。范围为 0–3600 的整数秒，0 表示直接等待下一阶段。上例的 90 秒仅为示例。

**第 4 局结束后固定休息 300 秒**，此时可省略 restSeconds 或传 300，其他值返回 400。其余局次缺少 restSeconds 返回 400，成绩不会被结算。

网站返回并实时推送 `event.tournament.rest`：

```json
{"afterRound":4,"durationSeconds":300,"startedAt":1790000000000,"endsAt":1790000300000}
```

页面显示剩余休息时间，倒计时到零后显示“休息结束，等待下一阶段”。休息期间不能开始下一轮投票或决赛（返回 409），到期后仍须服务器发送开赛请求。决赛资格可以在休息期间确认。同一局重复结算不会延长休息；传入不同 restSeconds 返回 409。服务重启与网页刷新均保留原截止时间。

### 暂停与恢复（上报密钥）

在 Minecraft 服务器成功执行管理员暂停指令后，由游戏插件调用：

```http
POST /api/v1/match/pause
Authorization: Bearer <SRC_API_KEY>
Content-Type: application/json
```
```json
{"eventId":"EVENT_ID","pauseId":"pause-0001","reason":"等待选手重新连接"}
```

暂停接口将状态写入 `event.tournament.pause`，包括 id、reason、startedAt，并通过 SSE 通知网站显示“游戏已暂停”。reason 可省略，最多 200 字符。原比赛 phase 保留；投票、小游戏、休息、晋级确认和决赛阶段均可暂停，赛前、已结束与往届联赛不能暂停。

恢复服务器比赛后，使用同一个 pauseId 调用：

```http
POST /api/v1/match/resume
Authorization: Bearer <SRC_API_KEY>
Content-Type: application/json
```
```json
{"eventId":"EVENT_ID","pauseId":"pause-0001"}
```

pauseId 为 1–100 位字母、数字、横线或下划线；每次新的暂停生成新 ID。同一次暂停或恢复重试复用原 ID，避免重复暂停或延长计时。恢复时须匹配当前暂停；不同 ID 返回 409。已恢复的旧指令重试不会影响新的暂停。每场最多记录 1000 次暂停。

暂停时冻结投票、休息及决赛倒计时，拒绝新增积分、进球和比赛阶段推进。恢复后截止时间增加暂停持续时间；开始时间保持原值。暂停状态及记录落盘，刷新和服务重启后继续冻结。暂停期间不会自动判定冠军。后台“同步暂停状态／同步恢复状态”也可手动同步网站。

这些接口用于同步网站状态。Minecraft 游戏逻辑的暂停与恢复由游戏服务器执行；游戏插件须在对应指令成功后调用接口。网站不会主动向 Minecraft 服务器发送控制命令。

## 5. 晋级与决赛

管理员确认总积分前二：

```http
POST /api/v1/admin/events/EVENT_ID/tournament
```
```json
{"type":"qualify"}
```

若第二、第三名同分，需要 `tieOrder` 数组，按裁判加赛结果排列所有晋级线同分队伍。例如 `{"type":"qualify","tieOrder":["红色杀手兔","蓝色雪地兔"]}`。系统不会按名字自动决定同分晋级者。

游戏端开始决赛：

```http
POST /api/v1/final/start
```
```json
{"eventId":"EVENT_ID"}
```

必须已确认两支决赛队伍并完成决赛前休息，服务端设置五分钟倒计时（300 秒）。进球上报：

```http
POST /api/v1/final/goal
```
```json
{"eventId":"EVENT_ID","team":"红色杀手兔","goalId":"final-goal-0001"}
```

每次真实进球生成唯一 goalId；同一进球重试必须复用原 ID，避免重复计分。team 必须是决赛队伍。服务端以接收请求时的时钟判断阶段：五分钟到期，进球多者获胜；相同进入 overtime，下一粒进球立即结束决赛。比赛已结束后拒绝新进球。计时结束由后台自动推进，不依赖网页打开，重启后继续按已保存的 endsAt 判断。决胜后 `event.tournament.final.finishedAt` 保存胜出时间（Unix 毫秒）；页面从此时起燃放冠军队色烟花 60 秒，刷新或重复上报不会重置时长。

后台通用控制接口支持 type：open-vote、close-vote、score、review-team-scores、archive-scores、complete-round、qualify、start-final、final-goal、final-tick、pause、resume；各字段规则同上。比赛状态由这些操作推进，不能通过元数据接口任意改状态和局数。

## 6. 公开查询与实时推送

| 方法与路径 | 内容 |
|---|---|
| `GET /api/v1/events` | 已发布的新赛制联赛与 activeEventId |
| `GET /api/v1/games` | 12 个常规游戏与决赛；含 id、name、logo |
| `GET /api/v1/leaderboard?eventId=...` | event、players、summary、version |
| `GET /api/v1/teams?eventId=...` | 队伍累计分数 |
| `GET /api/v1/players/:id?eventId=...` | 玩家详情 |
| `GET /api/v1/export?eventId=...` | JSON 导出 |
| `GET /api/v1/stream?eventId=...` | SSE：hello、snapshot、update、events |
| `GET /api/v1/avatar/:nameOrUUID` | 原始皮肤 PNG；不可用时返回纯黑 SVG |
| `GET /api/v1/health` | 服务运行状态 |

SSE hello 含 serverTime，用于校准本地倒计时；snapshot 为完整数据，update 含 event、变动玩家和 removed；events 更新联赛列表。固定 eventId 的连接不会跟随主联赛切换，省略 eventId 的连接会跟随。断线后重连会收到新快照。

```javascript
const stream = new EventSource('/api/v1/stream?eventId=EVENT_ID');
stream.addEventListener('snapshot', e => render(JSON.parse(e.data)));
stream.addEventListener('update', e => applyPatch(JSON.parse(e.data)));
```

前端头像从原始皮肤裁切脸部和帽层，超时、皮肤缺失、图像异常均显示不透明纯黑方块。默认头像替身不会代替失败结果。

## 7. 修改游戏配置（管理密钥）

配置按联赛独立保存。`GET /api/v1/games?eventId=EVENT_ID` 返回当前名称、logo、固定 `id` 和可编辑的上报 `gameId`。

```http
PATCH /api/v1/admin/events/EVENT_ID/games/bunny-party
```
```json
{"name":"派对冠军赛","gameId":"party_live","logo":"/assets/games/bunny-party.png"}
```

路径末尾使用游戏固定 id。请求字段可部分提供：name 为 1–80 字符，gameId 为 1–64 位字母、数字、横线或下划线（以字母或数字开头），logo 支持本站图片路径或不含账号密码的 HTTPS 地址。主站自动同步的图片可原样保存；本地 HTTP 模式下的主站图片也可作为该游戏的投票结果 logo，其余 HTTP 图片地址仍不接受。

整合启动时，主站已发布的顶层游戏自动加入本届目录，草稿与子游戏不单独加入。使用查询接口返回的固定 id 或上报 gameId；旧项目保留原固定 id 与历史标识，新增长标识会转换为稳定的 64 位标识。常规赛仍为 8 局。主站后续修改不会覆盖 Live 明确保存的名称与图片，隐藏或删除主站条目也不会删除 Live 的历史项目。

上传图片时提供 `logoData`，其值为 `data:image/png;base64,...`（也支持 image/jpeg、image/webp），解码后不超过 1 MB。服务端校验文件类型，并将图片保存到 `data/game-logos/`，返回 `/api/v1/game-logos/<hash>.png` 等可直接使用的路径。提供 logoData 时优先使用上传图片。

返回 `{"ok":true,"game":{...},"event":{...}}`。配置通过 SSE 同步，已经揭晓的项目会立即更新名称和 logo；修改前的原始投票结果仍保留。修改前后的分数都关联固定 id，不受改名影响。gameId 的新旧值均可用于投票结果、计分和结算接口，跨游戏的标识冲突返回 409。每个游戏最多保留 100 个历史上报标识。

决赛也支持修改名称、logo 和 gameId；决赛开赛、进球接口可选携带对应 gameId，提供时须匹配该联赛的决赛项目。修改显示名称不会改变五分钟进球赛规则。

后台“游戏配置”自动生成当前游戏的完整请求示例。下表列出默认配置，上线接入时以后台保存的配置或查询接口为准。

## 默认游戏 ID

镜像玩法属于「兔叽轰趴」，不作为独立游戏参与投票。该玩法的积分计入兔叽轰趴当前局的累计分数，使用其上报 gameId（默认 `bunny-party`）。

| ID | 游戏 | 本地 logo |
|---|---|---|
| bunny-party | 兔叽轰趴 | /assets/games/bunny-party.png |
| frost-hunt | 冰霜猎手 | /assets/games/frost-hunt.png |
| bunny-run | 小兔快跑 | /assets/games/bunny-run.png |
| cave-quest | 探窟灵兔 | /assets/games/cave-quest.png |
| rabbit-hole | 洞如脱兔 | /assets/games/rabbit-hole.png |
| four-burrows | 狡兔四窟 | /assets/games/four-burrows.png |
| carrot-clash | 萝卜冲突 | /assets/games/carrot-clash.png |
| mecha-brawl | 萝械乱斗 | /assets/games/mecha-brawl.png |
| rail-race | 轨道竞速 | /assets/games/rail-race.png |
| food-rush | 食材速递 | /assets/games/food-rush.png |
| rabbit-finale | 寸兔必争（决赛） | /assets/games/rabbit-finale.png |

## Debug

`/?debug=1` 是独立浏览器沙盒，存储在当前标签页的 sessionStorage。没有修改正式联赛的 Debug API。模拟操作复用正式赛制规则；结束模拟倒计时只改变沙盒的数据。


## MC 服务器完整快照同步

已绑定 MC 的赛事使用 `/api/v2/sync`。管理绑定、快照字段及恢复规则见 [MC-SYNC.md](MC-SYNC.md)。本页其余 v1 计分和状态操作适用于未绑定赛事。

## 每届人数设置

创建或修改联赛时传入 `teamSize: 3` 或 `teamSize: 4`。该设置保存在 `event.tournament.teamSize`，未设定的旧赛事按 3 人处理。每届固定 8 队；新建赛事默认 4 人 × 8 队，已有赛事保留原人数配置。已有名单超过新容量时拒绝保存，开赛或绑定 MC 后人数锁定。名单导入、自动同步、MC 快照和前台头像均按本届人数校验与显示。

报名预览可携带 `eventId`，导入时按目标赛事容量再次校验。MC 配置接口返回 `teamSize` 和 `teamCount`。当前附带插件仍限制每队 3 人；启用四人赛季前，需调整游戏服务器插件及报名站分队容量，网页设定不会自动修改它们。

## 后台手动结束与冠军修正

Live 后台赛事详情上方可“手动结束赛事”，已结束赛事可“修改冠军”。冠军候选来自本届名单及历史成绩中的队伍，也可暂不指定冠军。结束时须输入赛事全名确认；两种操作均须填写原因。

管理员读取 `GET /api/v1/admin/events/:id/result`，返回 `revision`、`ended`、`winner` 和候选 `teams`。保存使用 `PATCH /api/v1/admin/events/:id/result`：

```json
{"action":"finish","confirmName":"本届赛事全名","revision":"读取到的 revision","winner":"红色杀手兔","reason":"裁判确认"}
```

已结束赛事修改冠军时使用 `action: "champion"`；冠军待确认使用 `winner: null`。过期结果返回 409，不改动数据。接口沿用 signup 管理员权限及来源检查，游戏上报密钥不能调用。

手动结果保留名单、个人分、队伍分及决赛进球，停止接受后续计分、重置和 MC 快照覆盖。操作人、原因和修改前记录保存在 `data/live/live.sqlite`。本操作修改 Live 的赛事结果，游戏服务器中的比赛需由服内管理员安排结束。
