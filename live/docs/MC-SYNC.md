# MC 完整快照同步 v2

用于一场正式赛跨多个游戏世界的服务器。管理后台先导入本届 1–24 位选手的 Java UUID（带连字符）及标准颜色队伍，然后在“比赛控制”绑定 serverId 和新的 runId。绑定后旧计分、手动推进和名单修改接口返回 409。重赛请新建赛事。

## 请求

三个端点均使用 Authorization: Bearer，密钥不进入网页代码或 URL。

- `POST /api/v1/admin/events/:id/mc-sync`，管理密钥，JSON 为 `{ "serverId": "mc-main", "runId": "本次比赛唯一标识" }`。
- `GET /api/v2/sync/config?eventId=...&serverId=...&runId=...`，上报密钥，返回锁定 UUID 名单、标准颜色 ID 和最新版本。
- `POST /api/v2/sync`，上报密钥，接收下面的完整快照。

```json
{
  "schemaVersion": 1,
  "eventId": "Live 赛事 UUID",
  "serverId": "mc-main",
  "runId": "本次比赛唯一标识",
  "sequence": 1,
  "phase": "playing",
  "remainingSeconds": 120,
  "clockLabel": "游戏服务器计时",
  "clockRunning": true,
  "paused": false,
  "players": [{ "id": "参赛 Java UUID", "online": true }],
  "rounds": [{
    "number": 1, "gameId": "bunny-party", "multiplier": 1.5,
    "complete": false, "startedAt": 1790000000000,
    "players": [{ "id": "参赛 Java UUID", "rawScore": 101 }],
    "teams": [{ "id": "red", "rawScore": 303, "score": 455 }]
  }]
}
```

示例数组省略了其余成员：实际每份快照必须含本届绑定名单中的全部选手（支持 1–24 人）；每个轮次必须含名单中全部选手和 8 个颜色队伍的计分条目，未参赛队伍填零分。队伍 ID 为 red、orange、yellow、green、cyan、blue、purple、pink。队伍 score 是已乘倍率的实际分，个人 rawScore 不乘倍率。

已完成的轮次设置 complete=true、completedAt=毫秒时间戳；完整历史随每次快照携带。已结算的轮次不能被移除或恢复成未结算。允许更高版本修正分数，不能靠“只增不减”代替版本校验。

### 可选的小回合明细

已结算的常规游戏可在对应 `round` 中附带 `subRounds`。它记录各小回合**独立增加的队伍得分，已含本游戏倍率**，不是累计分，也不是个人原始分。网站不会再次乘倍率或把明细加到正式总积分上。

```json
{
  "subRounds": [
    { "number": 1, "teamScores": { "red": 200, "orange": 0, "yellow": 0, "green": 0, "cyan": 0, "blue": 0, "purple": 0, "pink": 0 } },
    { "number": 2, "teamScores": { "red": 255, "orange": 0, "yellow": 0, "green": 0, "cyan": 0, "blue": 0, "purple": 0, "pink": 0 } }
  ]
}
```

上例是红队本游戏权威结算 `score=455`、其余队伍均为零时的明细片段。规则如下：

- 只接受 `complete=true` 的常规游戏；1–32 个小回合，`number` 从 1 连续递增，不可重复或跳号。
- 每小回合必须包含 `round.teams` 中全部 8 个标准颜色 ID，零分显式填 `0`；只允许非负整数，不接受未知队伍或未知字段。
- 每队所有小回合分数之和必须精确等于本次 `round.teams` 中该队的权威 `score`。倍率及舍入后的分配由游戏端提供，网站不从总分猜测分配。
- 旧插件可以省略该字段。省略时保留同一游戏已有的明细；显式 `[]` 清除明细，比赛重置清空明细。
- 若后续权威整局分数修正后与保留明细失配，明细仍保留供管理员核对，但公开图表回退到全场逐游戏累计折线，并高亮所选游戏点。需重新上报匹配的明细，或在后台补录真实记录。

这是可选协议能力，不能据此认定现有 Minecraft 插件已经采集并上传各游戏的小回合。旧赛事或未采集的游戏仍只有整局结算分。后台补录与图表口径见 [赛后成绩历史](SCORE-HISTORY.md)。

phase 可为 setup、voting、playing、between、qualification、final-ready、final、overtime、finished。决赛阶段额外提供：

```json
{
  "final": {
    "teams": ["red", "blue"], "goals": {"red": 1, "blue": 0},
    "durationSeconds": 180,
    "winner": "red", "finishedAt": 1790000180000
  }
}
```

winner 和 finishedAt 只在 finished 阶段使用。服务器控制结果；网站不会因为倒计时归零自行选择冠军。当前插件实际决赛时长为 180 秒，手动模式和 Debug 的计时仍遵循原有规则。

## 去重与持久化

- 版本须单调递增。相同版本、相同 JSON 内容重试返回 duplicate=true，不重复改分。
- 相同版本不同内容、过期版本或不匹配的服务器/runId 返回 409。
- 成绩和去重记录写入同一个 SQLite 事务。提交成功后才响应成功并推送 SSE。
- 插件异步持久保存最新完整快照后发送。网络失败会重试；较新的完整快照包含全部历史，可以替代旧的中间快照。
- 插件磁盘状态文件必须随比赛备份。网站版本高于本地记录时，插件停止发送并提示恢复记录。
- 网页超过 10 秒未收到 MC 快照会提示同步中断，保留最后成绩。网页到网站的 SSE 连接状态与 MC 同步状态分别显示。

## 验证边界

已验证网站协议、权限、去重、乱序、事务失败回滚、重启及页面展示。插件完成编译与现有检查。尚未连接真实 Minecraft 服务器，需要测试赛事验证各游戏结算、暂停、强停、世界切换、断网和重启。
