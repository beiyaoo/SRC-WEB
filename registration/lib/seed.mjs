export const sections = [
  { id: 'basic', title: '基本信息', description: '先认识一下即将登场的你。' },
  { id: 'preferences', title: '参赛意向', description: '告诉我们你的想法，找到合拍的队友。' },
  { id: 'skills', title: '能力评估', description: '如实填写，帮助我们分配更平衡的队伍。' },
  { id: 'confirm', title: '确认与提交', description: '最后一步，我们赛场见。' },
];
export const settings = {
  title: 'SRC B7 / SRC 4 报名问卷',
  description: '新的赛场，熟悉的方块世界。准备好和我们一起开启下一场冒险了吗？',
  open: true,
  registrationDeadline: '',
  confirmHours: 24,
  debugMode: false,
  homeUrl: 'http://127.0.0.1:5173/',
  qqGroup: '943455560',
  qqGroupUrl: '',
  events: [{ name: 'SRC B7', subtitle: 'B 系列赛', date: '2026-10-04T19:30' }, { name: 'SRC 4', subtitle: '正赛', date: '2026-10-05T19:30' }],
  successMessage: '报名信息已提交，请加入赛事 QQ 群，等待管理组审核和分队结果公布。',
};
const question = (id, section, title, type, required, extra = {}) => ({ id, section, title, type, required, enabled: true, description: '', options: [], ...extra });
export const questions = [
  question('mc_username', 'basic', '你的 MC 正版账号是？', 'text', true, { description: '请填写正版游戏 ID，注意大小写，例如 forever_ning。', placeholder: '输入你的 Minecraft ID' }),
  question('schedule_ack', 'basic', '我已知晓 SRC B7 和 SRC 4 的举办时间', 'radio', true, { options: ['我已知晓', '你不准不知晓'] }),
  question('events', 'basic', '你想报名哪届活动？', 'checkbox', true, { description: '可以多选。', options: ['SRC B7（10.4）', 'SRC 4（10.5）', '我只想参加一个，但是参加哪个无所谓'] }),
  question('priority', 'basic', '如果只能选择一个活动，你想优先参与哪届？', 'radio', true, { options: ['SRC B7（10.4）', 'SRC 4（10.5）', '我无所谓，都行'] }),
  question('attitude', 'preferences', '你参加本次比赛的心态是？', 'radio', true, { description: '此题会影响组队情况。', options: ['我的夺冠意愿较强，希望赢得比赛！', '我会尽力表现，争取取得更好的名次！', '我不在乎名次，重在参与和体验！'] }),
  question('substitute', 'preferences', '你是否愿意成为替补？', 'radio', true, { options: ['否，我必须参加正赛', '是，替补也没有关系'] }),
  question('recording', 'preferences', '你是否考虑直播或者录屏？', 'checkbox', false, { description: '建议各位玩家录屏，并保留游戏日志。', options: ['我会直播', '我会录屏'] }),
  question('team_preference', 'preferences', '你是否有想要组队的队友，能否接受平衡性调整？', 'radio', true, { options: ['是，并且组不上我就不来了', '是，但是组不上也没关系', '否，我没有想要组队的队友'] }),
  question('teammates', 'preferences', '你意向的队友们是？', 'textarea', false, { description: '请填写他们的正版 MC 账号。双向选择优先，我们会尽量满足单向意愿，也可能根据队伍平衡性进行调整。如没有，请留空。', placeholder: '填写队友 ID，多个账号可换行分隔' }),
  question('message', 'preferences', '我想对管理组说的', 'textarea', false, { description: '你可以畅所欲言，例如不想和谁组队、对比赛的期待等等。', placeholder: '还有什么想告诉我们的吗？' }),
  question('pvp', 'skills', '你觉得自己的 PVP 水平如何？', 'rating', true, { description: '请如实填写。0 = 菜菜，10 = 厉害。' }),
  question('parkour', 'skills', '你觉得自己的跑酷能力如何？', 'rating', true, { description: '请如实填写。0 = 菜菜，10 = 厉害。' }),
  question('strategy', 'skills', '你觉得自己的团队协作与策略制定能力如何？', 'rating', true, { description: '请如实填写。0 = 菜菜，10 = 厉害。' }),
  question('agreement', 'confirm', '请仔细阅读并确认', 'checkbox', true, { minSelections: 5, description: '以下 5 项均需确认。', options: ['我确认填写信息准确无误', '赛前我将观看游戏规则视频和规则文档（b站官号：https://b23.tv/Ptof5Q6）', '我已安装 SRC 最新版专用模组（见 QQ 群文件）；若因未安装模组导致游玩体验下降，本人自行承担后果', '我会服从管理组的安排', '有意愿的玩家可加入 SRC 联赛 QQ 大群：943455560'] }),
];
