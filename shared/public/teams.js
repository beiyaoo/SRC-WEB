 
export const TEAMS = [
  {
    "id": "red",
    "name": "红色杀手兔",
    "short": "红",
    "color": "#f07178",
    "aliases": [
      "赤焰红兔",
      "红队"
    ]
  },
  {
    "id": "orange",
    "name": "橙色蘑菇兔",
    "short": "橙",
    "color": "#f5a06a",
    "aliases": [
      "橙光跃兔",
      "橙队"
    ]
  },
  {
    "id": "yellow",
    "name": "黄色沙漠兔",
    "short": "黄",
    "color": "#edcf6b",
    "aliases": [
      "金耀黄兔",
      "黄队"
    ]
  },
  {
    "id": "green",
    "name": "绿色森林兔",
    "short": "绿",
    "color": "#7fc99d",
    "aliases": [
      "翡翠绿兔",
      "绿队"
    ]
  },
  {
    "id": "cyan",
    "name": "青色长毛兔",
    "short": "青",
    "color": "#70cfd2",
    "aliases": [
      "碧海青兔",
      "青队"
    ]
  },
  {
    "id": "blue",
    "name": "蓝色雪地兔",
    "short": "蓝",
    "color": "#89aef2",
    "aliases": [
      "苍穹蓝兔",
      "蓝队"
    ]
  },
  {
    "id": "purple",
    "name": "紫色斑点兔",
    "short": "紫",
    "color": "#b696e2",
    "aliases": [
      "暮影紫兔",
      "紫队"
    ]
  },
  {
    "id": "pink",
    "name": "粉色垂耳兔",
    "short": "粉",
    "color": "#e79dc9",
    "aliases": [
      "樱花粉兔",
      "粉队"
    ]
  }
];
export function teamByName(value){const name=String(value??'').trim();return TEAMS.find(t=>t.name===name||t.id===name.toLowerCase()||t.aliases.includes(name));}
export const normalizeTeam=value=>teamByName(value)?.name??value;
