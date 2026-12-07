export const defaultRules = {
  eyebrow: 'HOW TO BECOME A CHAMPION',
  title: '从小队出发，争夺最终冠军。',
  items: [
    { title: '8 队 × {teamSize} 人', body: '最多 {playerLimit} 位选手参加。开赛后，参赛名单与分组锁定。' },
    { title: '游戏内投票，进行 8 场常规赛', body: '从 {gameCount} 个小游戏中逐轮投票，不重复游玩；网站仅展示投票倒计时，结束后接收游戏端推送的游戏与图标。' },
    { title: '总积分前二晋级', body: '个人榜累计未乘倍率的个人分；队伍榜累计各局队伍结算分，包含对应倍率。晋级线同分时，由裁判录入加赛结果。' },
    { title: '寸兔必争 · 进球决胜', body: '比赛时长以实际赛事配置为准。时间结束时进球多的队伍夺冠；若平局，进入加时，下一粒进球直接决定冠军。MC 同步赛事由服务器确认结果。' },
  ],
};

export function rulesText(text, values) {
  return text.replace(/\{(teamSize|playerLimit|gameCount)\}/g, (token, key) => String(values[key] ?? token));
}

export function renderRules(root, rules, values) {
  root.querySelector('[data-rules-eyebrow]').textContent = rules.eyebrow;
  root.querySelector('[data-rules-title]').textContent = rulesText(rules.title, values);
  root.querySelector('[data-rules-list]').replaceChildren(...rules.items.map(item => {
    const row = document.createElement('li'), title = document.createElement('b'), body = document.createElement('p');
    title.textContent = rulesText(item.title, values);
    body.textContent = rulesText(item.body, values);
    row.append(title, body); return row;
  }));
}
