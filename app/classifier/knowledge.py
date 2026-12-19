# -*- coding: utf-8 -*-
"""精细化音乐知识库：语种（国/粤/英/日/韩/闽南/法/西/无歌词等）、11 曲风、6 情绪、场景标签与 350+ 中外歌手多维画像。"""
from __future__ import annotations

import re
from typing import Dict, Tuple

# ---------- 合法枚举集合（用于 LLM 返回值与历史数据强校验，防止前端筛选器分裂） ----------
VALID_LANGUAGES = (
    "国语", "英语", "粤语", "韩语", "日语", "闽南语", "法语", "西班牙语", "泰语", "无歌词", "其他外语"
)
VALID_MOODS = (
    "暗黑氛围", "燃向动感", "轻快日常", "慵懒放松", "深情伤感", "温暖抒情"
)
VALID_GENRES = (
    "流行", "说唱与Hip-Hop", "R&B与灵魂", "电音与EDM", "摇滚与乐队",
    "舞曲与K-Pop", "民谣与独立", "爵士与轻电子", "乡村与蓝调", "古风与国风", "纯音乐与器乐"
)
VALID_SCENE_TAGS = (
    "深夜氛围", "适合开车", "工作学习", "运动健身", "二次元/游戏", "影视OST", "沉底老歌", "翻唱/Live"
)

# 同义词与旧版本标签兼容规范化映射
LANGUAGE_ALIASES = {
    "中文": "国语", "华语": "国语", "普通话": "国语", "Mandarin": "国语",
    "英文": "英语", "English": "英语",
    "广东话": "粤语", "Cantonese": "粤语",
    "台语": "闽南语", "河洛语": "闽南语",
    "韩文": "韩语", "日文": "日语", "西语": "西班牙语",
    "纯音乐": "无歌词", "器乐": "无歌词", "Instrumental": "无歌词",
}

MOOD_ALIASES = {
    "活泼轻快": "轻快日常",
    "轻快": "轻快日常",
    "欢快": "轻快日常",
    "Sunny": "轻快日常",
    "松弛慵懒": "慵懒放松",
    "慵懒": "慵懒放松",
    "放松": "慵懒放松",
    "Chill": "慵懒放松",
    "燃向提神": "燃向动感",
    "高能": "燃向动感",
    "动感": "燃向动感",
    "Energy": "燃向动感",
    "Drive": "燃向动感",
    "抒情治愈": "温暖抒情",
    "治愈": "温暖抒情",
    "温柔": "温暖抒情",
    "伤感": "深情伤感",
    "Blue": "深情伤感",
    "暗黑": "暗黑氛围",
    "氛围感": "暗黑氛围",
    "Midnight": "暗黑氛围",
}

GENRE_ALIASES = {
    "R&B与律动": "R&B与灵魂",
    "R&B": "R&B与灵魂",
    "灵魂乐": "R&B与灵魂",
    "说唱": "说唱与Hip-Hop",
    "嘻哈": "说唱与Hip-Hop",
    "Hip-Hop": "说唱与Hip-Hop",
    "Trap": "说唱与Hip-Hop",
    "电音": "电音与EDM",
    "电子": "电音与EDM",
    "EDM": "电音与EDM",
    "House": "电音与EDM",
    "摇滚": "摇滚与乐队",
    "乐队": "摇滚与乐队",
    "民谣": "民谣与独立",
    "独立": "民谣与独立",
    "乡村与原声": "乡村与蓝调",
    "乡村": "乡村与蓝调",
    "蓝调": "乡村与蓝调",
    "爵士与拉丁香颂": "爵士与轻电子",
    "爵士": "爵士与轻电子",
    "轻电子": "爵士与轻电子",
    "Lo-Fi": "爵士与轻电子",
    "古风": "古风与国风",
    "国风": "古风与国风",
    "纯音乐": "纯音乐与器乐",
    "古典": "纯音乐与器乐",
}

# ---------- 粤语识别 ----------
CANTONESE_LYRIC_CHARS = re.compile(r"[嘅喺咗佢唔咁乜嘢睇搵冇嚟啲㗎咩噃係]")
CANTONESE_LYRIC_PHRASES = re.compile(
    r"(点解|边个|依家|而家|咁样|唔好|唔会|唔知|唔系|唔想|唔使|乜嘢|几多|几时|靓女|拍拖|挂住|返去|翻去|讲不出|无谓|心淡)"
)
CANTONESE_LYRICIST_RE = re.compile(
    r"(黄伟文|黃偉文|林若宁|林若寧|陈咏谦|陳詠謙|潘伟源|潘偉源|潘源良|郑国江|鄭國江|向雪怀|向雪懷|林振强|林振強|刘卓辉|劉卓輝|陈少琪|陳少琪|阮世生|冯曦妤|馮曦妤|小美|李峻一|夏至|颉臣|頡臣|简宁|簡寧|梁伟文|梁偉文|林海峰|徐继宗|徐繼宗|邝兆昌|鄺兆昌|方杰|于逸尧|於逸堯|李克勤|李明声|黎彼得|卢国沾|盧國沾|甄健强|甄健強|梁栢坚|梁栢堅|小克|钟说|鍾說)"
)
MANDARIN_LYRICIST_RE = re.compile(
    r"(易家扬|易家揚|何启弘|何啟弘|姚若龙|姚若龍|姚谦|姚謙|许常德|許常德|李焯雄|李宗盛|小寒|葛大为|葛大為|小柯|汪苏泷|李荣浩|徐世珍|庄奴|王海涛|陈乐融|陈耀川|廖莹如|梁文福|木兰号|陈韦伶|火星电台|林怡凤|黄婷|崔惟楷|王裕宗|李安修|杨明学|蔡健雅|周杰伦|方文山|赵照|孙艺|刘志宏|刘得勋|陈蝶衣)"
)

HK_ARTISTS = {
    "陈奕迅", "张学友", "古巨基", "杨千嬅", "林忆莲", "陈小春", "陈慧琳", "李克勤",
    "张敬轩", "谢安琪", "郑中基", "谭咏麟", "草蜢", "郑秀文", "王菲", "莫文蔚",
    "容祖儿", "Twins", "Beyond", "张国荣", "梅艳芳", "陈百强", "林子祥", "徐小凤",
    "许冠杰", "周慧敏", "黎明", "郭富城", "刘德华", "AGA", "卫兰", "薛凯琪",
    "侧田", "麦浚龙", "林家谦", "MC 张天赋", "Dear Jane", "RubberBand", "陈柏宇",
    "周柏豪", "连诗雅", "吴雨霏", "卢巧音", "许志安", "苏永康", "梁汉文", "梁咏琪",
    "郑伊健", "陈慧娴", "关淑怡", "叶倩文", "林峯", "钟嘉欣", "谢霆锋", "Gareth.T",
    "方大同", "邓丽欣", "傅颖", "泳儿", "洪卓立", "周国贤", "C AllStar", "陈蕾",
    "Serrini", "林海峰", "达明一派", "太极", "温拿", "许廷铿", "胡鸿钧", "菊梓乔",
    "Gin Lee", "李幸倪", "张智霖", "何韵诗", "黄耀明", "王菀之", "蓝奕邦", "官恩娜",
    "关心妍", "陈晓东", "彭羚", "汤宝如", "黎瑞恩", "郑融", "方力申", "小肥",
    "Supper Moment", "林欣彤", "吴若希", "JW 王灏儿", "曾比特", "G.E.M.邓紫棋",
    "卢冠廷", "吕方", "关正杰", "罗文", "甄妮", "刘小慧", "王馨平", "杨采妮",
    "張子铭", "丁家怡", "黄贯中", "黄家驹", "邝美云", "周华健", "林奕匡", "陈苑淇"
}

PURE_CANTONESE_ARTISTS = {
    "杨千嬅", "李克勤", "张敬轩", "谢安琪", "谭咏麟", "草蜢", "郑秀文", "陈慧娴",
    "关淑怡", "卫兰", "AGA", "邓丽欣", "周柏豪", "陈百强", "Beyond", "张国荣",
    "梅艳芳", "林子祥", "徐小凤", "许冠杰", "容祖儿", "Twins", "侧田", "麦浚龙",
    "林家谦", "MC 张天赋", "Dear Jane", "陈柏宇", "连诗雅", "吴雨霏", "卢巧音",
    "许志安", "梁汉文", "郑伊健", "林峯", "钟嘉欣", "Gareth.T", "泳儿", "洪卓立",
    "周国贤", "陈蕾", "王菀之", "何韵诗", "黄耀明", "官恩娜", "关心妍", "汤宝如",
    "黎瑞恩", "方力申", "卢冠廷", "吕方", "关正杰", "罗文", "甄妮", "張子铭", "丁家怡",
    "林奕匡", "陈苑淇"
}

CANTONESE_TITLE_RE = re.compile(
    r"(粤语|\(粤\)|廣東|富士山下|浮夸|K歌之王|单车|夕阳无限好|最佳损友|葡萄成熟时|倾城|红日|护花使者|月半小夜曲|喜帖街|囍帖街|钟无艳|小城大事|可惜我是水瓶座|少女的祈祷|再见二丁目|处处吻|野孩子|终身美丽|默契|煞科|爱与诚|爱得太迟|必杀技|劲歌金曲|千千阙歌|飘雪|人生何处不相逢|海阔天空|光辉岁月|喜欢你|真的爱你|情人|冷雨夜|不再犹豫|一生何求|偏偏喜欢你|涟漪|分分钟需要你|男儿当自强|敢爱敢做|千亿个夜晚|一生中最爱|水中花|讲不出再见|爱在深秋|雾之恋|半梦半醒|忘情森巴舞|遥远的她|每天爱你多一些|只想一生跟你走|李香兰|饿狼传说|头发乱了|爱是永恒|暗涌|暧昧|偿还|执迷不悔|冷战|爱与痛的边缘|约定|邮差|给自己的情书|无赖|闭目入神|相依为命|献世|犯贱|乱世巨星|七友|酷爱|樱花树下|春秋|青春常驻|百年树木|骚灵情歌|罗生门|耿耿于怀|念念不忘|陀飞轮|苦瓜|一丝不挂|无人之境|沙龙|于心有愧|七百年后|人来人往|明年今日|Shall We Talk|打回原形|大开眼戒|落花流水|不如不见|黑择明|白玫瑰|裙下之臣|时代巨轮|岁月如歌|十面埋伏|防不胜防|绵绵|天下无双|与我常在|我的快乐时代|黄金时代|幸福摩天轮|每一个明天|今日|阿牛|阿士匹灵|低等动物|活着多好|孤儿仔|热岛小夜曲|花花宇宙|大日子|失忆周末|谁愿放手|前所未见|阁楼|临走前吻我|电灯胆|好好恋爱|他不准我哭|好心分手|三角志|垃圾|绝|奇洛李维斯的回信|给十年后的我|男孩像你|小玩意|灰色|倾斜|野花|依然|滴汗|假如让你吻下去|心野夜|再见悲哀|大哥|就算世界无童话|离家出走|心乱如麻|杂技|街灯晚餐|验伤|唯独你是不可取替|烂泥|男人最痛|越吻越伤心|老派约会之必要|银河修理员|神奇的糊涂魔药|一人之境|记忆棉|漫步人生路|上海滩|铁血丹心|世间始终你好|万水千山总是情|旧情绵绵|分手总要在雨天|蓝雨|太阳星辰|情已逝|丝丝记忆|月半弯|还是觉得你最好|爱火花|真情流露|怎么舍得你|你的名字我的姓氏|不老的传说|这么近那么远|有个人|天下太平|碌卡|我们万岁|任我行|时光倒流二十年|今天只做一件事|重口味|重头开始|不来也不去|难得有情人|我的亲爱|半点心|弥敦道|初初|灰姑娘|南瓜车|勇|我是羊|自由行|稀客|只谈风月不谈恋爱|到此为止|男左女右|合久必婚|宏愿|够钟|人非草木|你瞒我瞒|相爱很难|17岁|失恋|高山低谷|不能成情人|恋爱为何物|天空没有极限|想听)"
)

# ---------- 纯音乐 / 器乐精准识别 ----------
INSTRUMENTAL_ARTISTS = {
    "Yiruma", "李闰珉", "Johann Pachelbel", "Pachelbel", "久石让", "Joe Hisaishi",
    "坂本龙一", "Ryuichi Sakamoto", "Richard Clayderman", "理查德·克莱德曼",
    "Bandari", "班得瑞", "Ludovico Einaudi", "Max Richter", "Yanni", "雅尼",
    "Secret Garden", "神秘园", "Kenny G", "押尾光太郎", "押尾コータロー", "岸部真明",
    "DEPAPEPE", "V.K克", "林海", "文武贝", "陈致逸", "HOYO-MiX", "Thomas Bergersen",
    "Two Steps From Hell", "Hans Zimmer", "Kevin Kern", "George Winston", "Brian Crain",
    "David Nevue", "The Piano Guys", "2CELLOS", "Lindsey Stirling", "Maksim", "马克西姆",
    "Ayasa", "宗次郎", "喜多郎", "神思者", "DJ OKAWARI", "Nujabes", "石进", "昼夜",
    "Chopin", "Beethoven", "Mozart", "Bach", "Debussy", "Tchaikovsky", "Vivaldi",
    "Brian Tyler", "Ramin Djawadi", "Howard Shore", "John Williams", "Ennio Morricone",
    "Ólafur Arnalds", "Nils Frahm", "Yann Tiersen", "Fabrizio Paterlini", "Roberto Cacciapaglia"
}
INSTRUMENTAL_ARTISTS_LOWER = {a.lower() for a in INSTRUMENTAL_ARTISTS}

INSTRUMENTAL_TITLE_RE = re.compile(
    r"(纯音乐|Instrumental|River Flows in You|Kiss the Rain|Canon in D|\bPachelbel\b|卡农|梦中的婚礼|秋日私语|克罗地亚狂想曲|夜的钢琴曲|Merry Christmas Mr\.?\s*Lawrence|Sonata|Nocturne|Prelude|Symphony|Concerto|Etude|Waltz in|Op\.\s*\d+|BWV\s*\d+|Piano Solo|Guitar Solo|伴奏版|钢琴版)",
    re.I,
)

# ---------- 闽南语 / 台语识别（去除宽泛单字，不误伤国语） ----------
MINNAN_TITLE_RE = re.compile(
    r"(闽南语|台语版|蚵仔面线|志明与春娇|憨人|垃圾车|轧车|心中无别人|出头天|浪子回头|浪流连|爱情你比我想的阁较伟大|世界第一等|爱拼才会赢|家后|追追追|欢喜就好|酒后的心声|鼓声若响|向前走|树枝孤鸟|煞到你|鱼仔|明仔载|无眠|你啊你啊|雨夜花|思慕的人|海海人生|人生的歌)"
)

# 使用英文/拼音艺名的华语歌手
CHINESE_ENGLISH_NAME_ARTISTS = {
    "TizzyT", "Tizzy T", "GAI", "MC HotDog", "Jony J", "Capper", "KnowKnow", "Ty.",
    "ØZI", "Karencici", "9m88", "AGA", "Gareth.T", "BY2", "By2", "S.H.E", "Jam",
    "Higher Brothers", "Masiwei", "Psy.P", "Melo", "DZKnow", "VAVA", "VaVa", "Vinida",
    "Lexie Liu", "C-BLOCK", "Dough-Boy", "Step.jad", "J.Sheon", "Namewee", "Bii",
    "OSN", "Marz23", "Kafe.Hu", "AR", "Boi!", "PACT", "AIR", "Tia Ray", "TIA RAY",
    "G.E.M.", "JJ Lin", "Jay Chou", "Eason Chan", "Khalil Fong", "David Tao",
    "K.D", "F.I.R.", "A-Lin", "LBI利比", "en", "Zyboy忠宇", "h3R3", "Vinz-T",
    "揽佬SKAI ISYOURGOD", "KeyNG", "KEY.L刘聪", "JelloRio李佳隆"
}
CHINESE_ENGLISH_NAME_LOWER = {a.lower() for a in CHINESE_ENGLISH_NAME_ARTISTS}

# ---------- 法语 / 西班牙语 / 泰语 ----------
FRENCH_ARTISTS = {
    "Thomas Fersen", "Joe Dassin", "Stromae", "Indila", "Zaz",
    "Joyce Jonathan", "Alizée", "Édith Piaf", "Mylène Farmer",
    "Angèle", "Pomme", "Louane", "Yann Tiersen", "Keren Ann", "Clémentine",
    "Camille", "Coralie Clément", "Benjamin Biolay", "Hélène"
}
FRENCH_ARTISTS_LOWER = {a.lower() for a in FRENCH_ARTISTS}
FRENCH_TITLE_RE = re.compile(
    r"(Champs-Élysées|Je t'aime|La Vie En Rose|Sous le ciel|Non, je ne|L'amour|C'est|Félix|\bPour\b|\bAvec\b|\bDans\b|\bMon\b|\bMa\b|\bMes\b|\bLes\b|\bDes\b|\bUne\b)",
    re.I,
)

SPANISH_ARTISTS = {
    "Álvaro Soler", "Sebastián Yatra", "Luis Fonsi", "Enrique Iglesias",
    "Maluma", "J Balvin", "Bad Bunny", "Daddy Yankee", "Ricky Martin", "Marc Anthony",
    "Rosalía", "Morat", "Jesse & Joy", "Reik", "Camilo", "Karol G", "Becky G",
    "Gipsy Kings", "Julio Iglesias", "Juanes", "Nicky Jam", "Ozuna"
}
SPANISH_ARTISTS_LOWER = {a.lower() for a in SPANISH_ARTISTS}
SPANISH_TITLE_RE = re.compile(
    r"(ñ|¡|¿|\bEl Camino\b|\bSofia\b|\bLa Cintura\b|\bUn Año\b|\bDespacito\b|\bCorazón\b|\bAmor\b|\bBaila\b|\bVivir\b|\bContigo\b|\bMañana\b|\bSin Ti\b|\bLa Bicicleta\b|\bChantaje\b)",
    re.I,
)

THAI_RE = re.compile(r"[\u0e00-\u0e7f]")

# ---------- 韩语 ----------
KPOP_UPBEAT_ARTISTS = {
    "TWICE", "Apink", "T-ara", "T-ARA", "MOMOLAND", "BESTie", "BLACKPINK", "BTS",
    "EXO", "BIGBANG", "G-DRAGON", "GD", "权志龙", "TAEYANG", "太阳", "少女时代",
    "Girls' Generation", "Red Velvet", "GFRIEND", "MAMAMOO", "OH MY GIRL", "ITZY",
    "aespa", "NewJeans", "IVE", "LE SSERAFIM", "(G)I-DLE", "PSY", "Super Junior",
    "2NE1", "Wonder Girls", "KARA", "SISTAR", "AOA", "EXID", "miss A", "f(x)",
    "4Minute", "SHINee", "CNBLUE", "FTISLAND", "DAY6", "SEVENTEEN", "NCT", "WINNER",
    "iKON", "ZICO", "朴宰范", "Jay Park", "宣美", "SUNMI", "泫雅", "HyunA", "请夏",
    "CHUNG HA", "华莎", "JENNIE", "LISA", "ROSÉ", "JISOO", "S.E.S.", "Fin.K.L",
    "Brown Eyed Girls", "After School", "Orange Caramel", "Nine Muses", "Lovelyz",
    "WJSN", "fromis_9", "IZ*ONE", "STAYC", "FIFTY FIFTY", "ILLIT", "BABYMONSTER",
    "NMIXX", "Girl's Day", "Secret", "Rainbow", "Crayon Pop", "Loco", "Crush",
    "Zion.T", "DEAN", "Rain", "BoA", "东方神起", "2PM", "B1A4", "INFINITE",
    "BEAST", "Highlight", "GOT7", "MONSTA X", "Stray Kids", "TXT", "ENHYPEN", "BIBI"
}
KPOP_UPBEAT_LOWER = {a.lower() for a in KPOP_UPBEAT_ARTISTS}

KR_BALLAD_ARTISTS = {
    "Sunny Hill", "SS501", "Krystal", "IU", "李知恩", "太妍", "TAEYEON", "泰妍",
    "金泰妍", "白智英", "Gummy", "Lyn", "Davichi", "Heize", "Punch", "CHEN",
    "伯贤", "BAEKHYUN", "Ailee", "Bol4", "脸红的思春期", "볼빨간사춘기", "10cm",
    "10CM", "AKMU", "乐童音乐家", "Standing Egg", "Acourve", "J.Rabbit", "Urban Zakapa",
    "Roy Kim", "Eddy Kim", "Paul Kim", "郑承焕", "朴孝信", "成始璄", "张凡俊",
    "Busker Busker", "李遐怡", "LEE HI", "白艺潾", "Yerin Baek", "Sondia", "K.Will",
    "SG Wannabe", "2AM", "金娜英", "Ben", "MeloMance", "J_ust", "JANNABI", "잔나비",
    "权珍雅", "郑恩地"
}
KR_BALLAD_LOWER = {a.lower() for a in KR_BALLAD_ARTISTS}

# ---------- 日语 ----------
JP_ARTISTS = {
    "つじあやの", "辻亚弥乃", "YOASOBI", "米津玄师", "米津玄師", "Kenshi Yonezu", "宇多田光", "宇多田ヒカル",
    "中岛美嘉", "中島美嘉", "中岛美雪", "中島美雪", "滨崎步", "濱崎步", "安室奈美惠", "仓木麻衣", "坂井泉水",
    "ZARD", "Aimer", "LiSA", "RADWIMPS", "Official髭男dism", "King Gnu", "藤井风",
    "藤井 風", "藤井風", "Fujii Kaze", "Vaundy", "优里", "あいみょん", "爱缪", "Aimyon", "ヨルシカ", "Yorushika",
    "ずっと真夜中でいいのに。", "ZUTOMAYO", "Ado", "Eve", "Mrs. GREEN APPLE", "back number",
    "ONE OK ROCK", "SEKAI NO OWARI", "岚", "ARASHI", "SMAP", "平井坚", "福山雅治",
    "小田和正", "桑田佳祐", "玉置浩二", "安全地带", "德永英明", "谷村新司",
    "泽野弘之", "澤野弘之", "椎名林檎", "东京事变", "大冢爱", "西野加奈", "手嶌葵",
    "夏川里美", "Kiroro", "生物股长", "柚子", "可苦可乐", "Mr.Children", "Spitz",
    "BUMP OF CHICKEN", "中森明菜", "松田圣子", "山口百惠", "竹内玛莉亚", "山下达郎",
    "松原美纪", "Miki Matsubara", "小野丽莎", "Lisa Ono", "花泽香菜", "初音ミク",
    "鹿乃", "锁那", "milet", "星野源", "秦基博", "平井大", "清水翔太", "JUJU",
    "MISIA", "YUI", "miwa", "向井太一", "森山直太朗", "岡崎律子", "BEGIN", "木村弓",
    "ビッケブランカ", "伊藤サチコ", "majiko", "このきち", "火西肆", "Creepy Nuts",
    "几田りら", "ikura", "MAISONdes", "MyGO!!!!!", "Ave Mujica", "结束乐队", "結束バンド"
}
JP_ARTISTS_LOWER = {a.lower() for a in JP_ARTISTS}

# ---------- 二次元 / ACG / 游戏原声识别 ----------
ACG_GAME_ARTISTS = {
    "HOYO-MiX", "陈致逸", "塞壬唱片-MSR", "初音ミク", "洛天依", "言和", "乐正绫",
    "SawanoHiroyuki[nZk]", "泽野弘之", "梶浦由记", "Aimer", "LiSA", "YOASOBI",
    "RADWIMPS", "米津玄师", "米津玄師", "Kenshi Yonezu", "Ado", "Eve", "ヨルシカ", "Yorushika",
    "ZUTOMAYO", "ずっと真夜中でいいのに。", "Vaundy", "King Gnu", "Official髭男dism",
    "Mrs. GREEN APPLE", "花泽香菜", "早见沙织", "水树奈奈", "鹿乃", "锁那",
    "三无MarBlue", "ReoNa", "ClariS", "GARNiDELiA", "EGOIST", "Supercell",
    "MyGO!!!!!", "Ave Mujica", "Roselia", "Poppin'Party", "结束乐队", "結束バンド",
    "kessoku band", "TK from 凛として時雨", "Linked Horizon", "SiM", "Creepy Nuts",
    "milet", "几田りら", "ikura", "MAISONdes"
}
ACG_GAME_ARTISTS_LOWER = {a.lower() for a in ACG_GAME_ARTISTS}
ACG_GAME_TITLE_RE = re.compile(
    r"(原神|Genshin|崩坏|Honkai|星穹铁道|绝区零|明日方舟|Arknights|鸣潮|英雄联盟|League of Legends|双城之战|Arcane|王者荣耀|鬼灭之刃|咒术回战|进击的巨人|电锯人|间谍过家家|孤独摇滚|葬送的芙莉莲|铃芽之旅|你的名字|天气之子|千与千寻|哈尔的移动城堡|宫崎骏|新海诚|刀剑神域|火影忍者|海贼王|名侦探柯南|初音|VOCALOID|动画|动漫|番剧|游戏原声|\bOP\d?\b|\bED\d?\b)",
    re.I,
)

# ==============================================================================
# 结构化歌手多维画像库：artist_lower -> (genre, default_mood, scene_tags)
# 解决“无情绪词歌名全被判成流行/抒情”的核心引擎底座
# ==============================================================================

ARTIST_PROFILES: Dict[str, Tuple[str, str, Tuple[str, ...]]] = {}


def _reg(artists, genre: str, mood: str, tags: Tuple[str, ...] = ()) -> None:
    for a in artists:
        ARTIST_PROFILES[a.lower()] = (genre, mood, tags)


# 1. Midnight 暗黑氛围 R&B / Alternative R&B / 深夜迷幻
_reg(
    [
        "The Weeknd", "DPR IAN", "Frank Ocean", "SZA", "Giveon", "Daniel Caesar",
        "Brent Faiyaz", "Bryson Tiller", "6LACK", "PARTYNEXTDOOR", "Chase Atlantic",
        "Joji", "keshi", "FKA twigs", "James Blake", "BANKS", "Sabrina Claudio",
        "Kehlani", "Summer Walker", "H.E.R.", "Miguel", "dvsn", "Majid Jordan",
        "blackbear", "ZAYN", "Jorja Smith", "Kali Uchis", "Jhené Aiko", "Tinashe",
        "Alina Baraz", "Snoh Aalegra", "Lucky Daye", "Ari Lennox", "Steve Lacy",
        "Two Feet", "Labrinth", "Sevdaliza", "DEAN", "BIBI", "Jackson Wang", "王嘉尔",
        "ØZI", "Gareth.T", "h3R3", "Vinz-T", "JMSN", "Demxntia", "d4vd", "David Kushner",
        "Isabel LaRosa", "Artemas", "Tory Lanez", "Chris Grey", "PLVTINUM", "Darci",
        "Kina", "s0rrow",
    ],
    "R&B与灵魂",
    "暗黑氛围",
    ("深夜氛围",),
)

# 暗黑迷幻独立/流行/摇滚（非 R&B 但强 Midnight 暗黑氛围）
_reg(
    [
        "The Neighbourhood", "Cigarettes After Sex", "Billie Eilish", "Lana Del Rey",
        "Melanie Martinez", "Sub Urban", "Børns", "BORNS", "Lorde", "Arctic Monkeys",
        "Depeche Mode", "Massive Attack", "Portishead", "Crystal Castles", "Mr.Kitty",
        "Pastel Ghost", "Mareux", "Molchat Doma", "草东没有派对", "万能青年旅店",
        "陈婧霏", "重塑雕像的权利", "福禄寿FloruitShow",
    ],
    "摇滚与乐队",
    "暗黑氛围",
    ("深夜氛围",),
)
# 对 Billie Eilish / Lana Del Rey / Melanie Martinez / Lorde / Sub Urban 细化曲风为民谣与独立/流行
for _a in ("Billie Eilish", "Lana Del Rey", "Melanie Martinez", "Lorde", "Sub Urban", "陈婧霏"):
    ARTIST_PROFILES[_a.lower()] = ("民谣与独立", "暗黑氛围", ("深夜氛围",))

# 2. Flow 欧美说唱 / Hip-Hop / Trap（高燃 / 暗黑两脉均归入说唱与Hip-Hop）
_reg(
    [
        "NF", "Eminem", "Kendrick Lamar", "J. Cole", "Kanye West", "Ye", "Drake",
        "Post Malone", "Jack Harlow", "Logic", "Wiz Khalifa", "Snoop Dogg", "Dr. Dre",
        "50 Cent", "2Pac", "Tupac", "The Notorious B.I.G.", "Jay-Z", "Nas", "Lil Nas X",
        "Central Cee", "Pop Smoke", "Stormzy", "Dave", "Aitch", "Flo Rida", "Pitbull",
        "Black Eyed Peas", "Macklemore", "Ryan Lewis", "G-Eazy", "Machine Gun Kelly",
        "Nicki Minaj", "Cardi B", "Megan Thee Stallion", "Ice Spice", "Ty Dolla $ign",
        "GAI", "GAI周延", "法老", "马思唯", "Masiwei", "Higher Brothers", "谢帝",
        "热狗", "MC HotDog", "顽童MJ116", "瘦子E.SO", "派克特", "PACT", "盛宇",
        "KEY.L刘聪", "早安", "杨和苏", "杨和苏KeyNG", "黄旭", "VAVA", "VaVa",
        "Vinida", "万妮达", "C-BLOCK", "弹壳", "小鬼-王琳凯", "揽佬", "揽佬SKAI ISYOURGOD",
    ],
    "说唱与Hip-Hop",
    "燃向动感",
    ("适合开车", "运动健身"),
)
_reg(
    [
        "Metro Boomin", "Travis Scott", "Future", "21 Savage", "Playboi Carti",
        "Juice WRLD", "XXXTENTACION", "Lil Uzi Vert", "Lil Baby", "Gunna",
        "Don Toliver", "A$AP Rocky", "Tyler, The Creator", "Baby Keem", "Kid Cudi",
        "Roddy Ricch", "Yeat", "Ken Carson", "Destroy Lonely", "Young Thug",
        "Lil Peep", "Trippie Redd", "Ski Mask The Slump God", "$uicideboy$",
        "Mac Miller", "TizzyT", "Tizzy T", "王以太", "艾热", "艾热AIR", "Jony J",
        "Capper", "KnowKnow", "Psy.P", "Melo", "乃万", "姜云升", "沙一汀",
        "蛋堡", "国蛋", "满舒克", "高尔宣", "OSN", "AR", "Dough-Boy", "Step.jad",
        "Kafe.Hu", "Ty.", "JelloRio李佳隆",
    ],
    "说唱与Hip-Hop",
    "暗黑氛围",
    ("深夜氛围", "适合开车"),
)
# 王以太、艾热、TizzyT、蛋堡、国蛋、Mac Miller 偏律动/松弛而非暗黑
for _a in ("王以太", "艾热", "艾热AIR", "TizzyT", "Tizzy T", "蛋堡", "国蛋", "Mac Miller", "满舒克", "Jony J"):
    ARTIST_PROFILES[_a.lower()] = ("说唱与Hip-Hop", "慵懒放松", ("适合开车",))

# 3. Energy 电音 / EDM / House / Future Bass / Melodic Dubstep / Phonk
_reg(
    [
        "ILLENIUM", "Vicetone", "Alan Walker", "Martin Garrix", "Avicii", "Kygo",
        "Marshmello", "The Chainsmokers", "Calvin Harris", "Zedd", "Skrillex",
        "David Guetta", "Tiësto", "Tiesto", "Gryffin", "Said The Sky", "Seven Lions",
        "Porter Robinson", "Madeon", "Daft Punk", "ODESZA", "Fred again..", "Tobu",
        "TheFatRat", "K-391", "Elektronomia", "Ahrix", "Jim Yosef", "Different Heaven",
        "NCS", "NoCopyrightSounds", "R3HAB", "Hardwell", "Armin van Buuren", "Afrojack",
        "Steve Aoki", "Dimitri Vegas & Like Mike", "Alesso", "Galantis", "Clean Bandit",
        "Jonas Blue", "Sigala", "Robin Schulz", "Lost Frequencies", "Felix Jaehn",
        "Disclosure", "Flume", "San Holo", "SLANDER", "Excision", "Subtronics", "Rezz",
        "deadmau5", "Eric Prydz", "Swedish House Mafia", "KSHMR", "Don Diablo",
        "Oliver Heldens", "Tchami", "Malaa", "Fisher", "Peggy Gou", "Anyma", "Bicep",
        "Alok", "MEDUZA", "Joel Corry", "Jax Jones", "Becky Hill", "Krewella",
        "Cash Cash", "Nicky Romero", "W&W", "Timmy Trumpet", "Vini Vici", "Alan Fitzpatrick",
        "Kordhell", "DVRST", "PlayaPhonk", "Interworld", "Hensonn", "GHOSTFACE PLAYA",
        "S3RL", "Vexento", "Lensko", "Disfigure", "Cartoon", "Janji", "DEAF KEV",
        "Odetari", "Caravan Palace", "DAISHI DANCE", "Charli XCX", "Charli xcx",
        "PinkPantheress", "M83", "Kavinsky", "Carpenter Brut", "Perturbator",
        "HARDX", "NX!ZE", "HRXSTAL", "$uNDOWN", "6arelyhuman", "Asteria",
        "K/DA", "League of Legends", "VALORANT", "Grabbitz",
    ],
    "电音与EDM",
    "燃向动感",
    ("适合开车", "运动健身"),
)

# 4. Drive 节奏感强、适合开车（摇滚乐队 + 驾驶节奏舞曲）
_reg(
    [
        "Imagine Dragons", "OneRepublic", "Linkin Park", "Coldplay", "Maroon 5",
        "Fall Out Boy", "Panic! At The Disco", "Twenty One Pilots", "Green Day",
        "Muse", "The Killers", "Foo Fighters", "Queen", "AC/DC", "Bon Jovi",
        "Guns N' Roses", "Nirvana", "Oasis", "Radiohead", "Pink Floyd",
        "Red Hot Chili Peppers", "My Chemical Romance", "Paramore", "Måneskin", "Maneskin",
        "The Score", "Skillet", "Starset", "Three Days Grace", "Breaking Benjamin",
        "Bring Me The Horizon", "Nothing But Thieves", "Royal Blood", "Cage The Elephant",
        "The Strokes", "Glass Animals", "Tame Impala", "Bastille", "Avril Lavigne",
        "Aerosmith", "Metallica", "Led Zeppelin", "The Rolling Stones", "U2", "Blur",
        "Suede", "The Smiths", "The Cure", "Eagles", "The Beatles", "Bob Seger",
        "Mando Diao", "AJR", "Fun.", "Alice Merton", "ONE OK ROCK", "King Gnu",
        "五月天", "五月天 阿信", "告五人", "痛仰乐队", "新裤子", "逃跑计划", "回春丹",
        "康姆士COM'Z", "Beyond", "伍佰", "伍佰 & China Blue", "张震岳", "动力火车",
        "许巍", "汪峰", "黑豹乐队", "郑钧", "刺猬", "棱镜乐队", "夏日入侵企画",
        "橘子海", "旅行团乐队", "霓虹花园", "八三夭", "老王乐队", "茄子蛋", "信乐团",
        "苏见信", "F.I.R.", "飞儿乐团", "萧敬腾", "狮子LION", "梁博", "苏打绿", "鱼丁糸",
        "唐朝乐队", "窦唯", "崔健", "零点乐队", "二手玫瑰", "盘尼西林", "达达乐队",
        "五条人", "声音碎片", "声音玩具", "海朋森", "法兹乐队", "银河快递", "和平饭店",
        "脆莓", "帆布小镇", "麋先生", "美秀集团", "甜约翰", "傻子与白痴", "TRASH",
    ],
    "摇滚与乐队",
    "燃向动感",
    ("适合开车",),
)
# Max Oazo / Ava Max / RAYE / Dua Lipa / Lady Gaga 驾驶与律动舞曲
_reg(
    [
        "Max Oazo", "Ava Max", "RAYE", "Lady Gaga", "Rihanna", "Beyoncé", "Doja Cat",
        "Bebe Rexha", "Anne-Marie", "Ellie Goulding", "Tove Lo", "Zara Larsson",
        "Inna", "Edward Maya", "Sia", "P!nk", "Kesha", "LMFAO",
        "Michael Jackson", "Tate McRae", "XG", "KATSEYE", "Selena Gomez",
        "Demi Lovato", "Akon", "Taio Cruz", "Pitbull", "Fuerza Regida", "Grupo Frontera",
    ],
    "舞曲与K-Pop",
    "燃向动感",
    ("适合开车", "运动健身"),
)

# 5. Sunny 轻快、欢快、日常（欧美/华语轻快流行 + K-Pop 舞曲）
_reg(
    [
        "JVKE", "Bazzi", "Bruno Mars", "Dua Lipa", "Sabrina Carpenter", "Katy Perry",
        "Taylor Swift", "Justin Bieber", "Shawn Mendes", "Charlie Puth", "Ariana Grande",
        "Justin Timberlake", "Carly Rae Jepsen", "Meghan Trainor", "Nicky Youre",
        "Peder Elias", "Jason Mraz", "Lenka", "Colbie Caillat", "Harry Styles",
        "Ed Sheeran", "Miley Cyrus", "Chappell Roan", "Troye Sivan", "One Direction",
        "Backstreet Boys", "NSYNC", "Spice Girls", "Britney Spears", "Christina Aguilera",
        "Camila Cabello", "Olivia Dean", "Benson Boone", "Stephen Sanchez", "Em Beihold",
        "Mindy Gledhill", "Us The Duo", "Walk off the Earth", "Christopher", "S Club 7",
        "Jessie J", "Pharrell Williams", "Jason Derulo", "Usher", "Chris Brown", "Ne-Yo",
        "Álvaro Soler", "Sebastián Yatra", "Luis Fonsi", "Shakira", "Enrique Iglesias",
        "王心凌", "蔡依林", "S.H.E", "BY2", "By2", "潘玮柏", "王力宏", "汪苏泷",
        "卢广仲", "大张伟", "旺福", "大嘴巴", "卓文萱", "元若蓝", "林依晨", "罗志祥",
        "草蜢", "南拳妈妈", "徐怀钰", "郭静", "江语晨", "YOASOBI", "Mrs. GREEN APPLE",
        "Official髭男dism", "星野源", "つじあやの",
    ],
    "流行",
    "轻快日常",
    (),
)
# K-Pop 主流舞曲组
_reg(
    [
        "TWICE", "Apink", "T-ara", "T-ARA", "MOMOLAND", "BESTie", "BLACKPINK", "BTS",
        "EXO", "BIGBANG", "G-DRAGON", "GD", "权志龙", "TAEYANG", "少女时代",
        "Girls' Generation", "Red Velvet", "GFRIEND", "MAMAMOO", "OH MY GIRL", "ITZY",
        "aespa", "NewJeans", "IVE", "LE SSERAFIM", "(G)I-DLE", "PSY", "Super Junior",
        "2NE1", "Wonder Girls", "KARA", "SISTAR", "AOA", "EXID", "miss A", "f(x)",
        "4Minute", "SHINee", "SEVENTEEN", "NCT", "WINNER", "iKON", "ZICO", "朴宰范",
        "Jay Park", "宣美", "SUNMI", "泫雅", "HyunA", "请夏", "CHUNG HA", "JENNIE",
        "LISA", "ROSÉ", "JISOO", "STAYC", "FIFTY FIFTY", "ILLIT", "BABYMONSTER",
        "NMIXX", "Stray Kids", "TXT", "ENHYPEN", "Rain", "BoA", "GOT7", "MONSTA X",
    ],
    "舞曲与K-Pop",
    "轻快日常",
    ("适合开车",),
)

# 6. Blue 伤感、低落、深情
_reg(
    [
        "Sam Smith", "Adele", "Lewis Capaldi", "James Arthur", "Dean Lewis",
        "Alec Benjamin", "Conan Gray", "Olivia Rodrigo", "Gracie Abrams", "Tom Odell",
        "Kodaline", "James Blunt", "Damien Rice", "Passenger", "Birdy", "Christina Perri",
        "Calum Scott", "Sasha Alex Sloan", "JP Saxe", "Julia Michaels", "Halsey",
        "Anson Seabra", "Hayd", "Lukas Graham", "Teddy Swims", "Alex Warren", "sombr",
        "Lola Young", "Gigi Perez", "Hozier", "Blue", "Darren Hayes", "Reynard Silva",
        "Alexander 23", "Chelsea Cutler", "gnash", "Sleeping At Last", "Tom Rosenthal",
        "Celine Dion", "Céline Dion", "John Legend", "Whitney Houston", "Mariah Carey",
        "Westlife", "Ronan Keating", "Shayne Ward", "Michael Learns To Rock",
        "薛之谦", "周兴哲", "Eric周兴哲", "林宥嘉", "梁静茹", "张惠妹", "杨宗纬",
        "阿桑", "丁当", "颜人中", "队长", "张碧晨", "A-Lin", "黄丽玲", "G.E.M.邓紫棋",
        "李圣杰", "张信哲", "阿杜", "游鸿明", "张宇", "辛晓琪", "许美静", "彭佳慧",
        "郁可唯", "胡夏", "任然", "刘若英", "郑中基", "古巨基", "杨千嬅", "卫兰",
        "张敬轩", "侧田", "陈柏宇", "周柏豪", "IU", "李知恩", "太妍", "TAEYEON",
        "白智英", "Davichi", "Heize", "Punch", "Ailee", "Aimer", "中岛美嘉", "中島美嘉",
        "米津玄师", "米津玄師", "Kenshi Yonezu", "back number", "优里", "ヨルシカ", "Yorushika", "milet",
    ],
    "流行",
    "深情伤感",
    (),
)
_reg(
    [
        "Flora Cash", "Lord Huron", "Mitski", "Phoebe Bridgers", "Bon Iver",
        "Daughter", "Sufjan Stevens", "Cigarettes After Sex", "毛不易", "宋冬野",
        "马頔", "尧十三", "李志", "隔壁老樊", "柳爽", "郭旭", "陈雪凝", "枯木逢春",
    ],
    "民谣与独立",
    "深情伤感",
    (),
)
# 保持 Cigarettes After Sex 为暗黑氛围
ARTIST_PROFILES["cigarettes after sex"] = ("摇滚与乐队", "暗黑氛围", ("深夜氛围",))

# 7. Chill 慵懒、放松、适合工作（轻电子/爵士/City Pop + 独立民谣 + 柔顺 R&B + 纯音乐）
_reg(
    [
        "Laufey", "Norah Jones", "Chet Baker", "Nujabes", "DJ OKAWARI", "Jinsang",
        "LANY", "HONNE", "Lauv", "Jeremy Zucker", "Clairo", "Men I Trust",
        "beabadoobee", "Mac DeMarco", "Rex Orange County", "Bruno Major", "khai dreams",
        "mxmtoon", "boy pablo", "Still Woozy", "Omar Apollo", "Pink Sweat$",
        "Daniela Andrade", "Carla Bruni", "Carpenters", "小野丽莎", "Lisa Ono",
        "山下达郎", "竹内玛莉亚", "松原美纪", "Miki Matsubara", "藤井风", "Fujii Kaze",
        "宇多田光", "宇多田ヒカル", "落日飞车", "椅子乐团 The Chairs", "9m88",
        "王若琳", "deca joins", "甜梅号", "雷擎", "Karencici", "Julia Wu 吴卓源",
        "Joe Dassin", "Thomas Fersen", "Pomme", "Keren Ann", "Clémentine",
        "Bôa", "Hotel Ugly", "mj apanay", "aren park", "JORDANN", "Powfu", "Rxseboy",
        "Shiloh Dynasty", "Sagun", "potsu", "Idealism", "Joakim Karud", "Lakey Inspired",
        "Phoebe Ryan", "Myles Smith", "Shaboozey", "C418", "Toby Fox", "Cécile Corbel",
        "Papa Tin", "Gorillaz", "TYSM", "Victony",
    ],
    "爵士与轻电子",
    "慵懒放松",
    ("工作学习", "深夜氛围"),
)
_reg(
    [
        "方大同", "陶喆", "余佳运", "郭顶", "李玖哲", "曹格", "袁娅维", "袁娅维TIA RAY",
        "单依纯", "孙盛希", "Khalid", "John Mayer", "Jack Johnson", "Crush", "Zion.T",
        "Bol4", "脸红的思春期", "AKMU", "乐童音乐家", "10cm", "10CM", "Standing Egg",
        "白艺潾", "Yerin Baek", "李遐怡", "LEE HI",
    ],
    "R&B与灵魂",
    "慵懒放松",
    ("工作学习",),
)
_reg(
    [
        "陈绮贞", "房东的猫", "赵雷", "陈粒", "李健", "朴树", "老狼", "张悬", "安溥",
        "陈鸿宇", "谢春花", "焦迈奇", "好妹妹", "牛奶咖啡", "鹿先森乐队", "丢火车",
        "程璧", "莫西子诗", "岑宁儿", "魏如萱", "孟慧圆", "万玲琳", "花粥", "阿肆",
        "刘瑞琦", "沈以诚", "徐秉龙", "金玟岐", "买辣椒也用券", "任素汐", "蔡健雅",
        "戴佩妮", "徐佳莹", "陈珊妮", "自然卷", "林一峰", "雷光夏", "王汇筑",
        "理想混蛋", "南西肯恩", "脆乐团", "好乐团 GoodBand", "Fine乐团",
        "Simon & Garfunkel", "Bob Dylan", "Vance Joy", "Lumineers", "Mumford & Sons",
        "Ingrid Michaelson", "Gabrielle Aplin", "M2M", "Dido", "Jewel", "Emily Hearn",
        "Pajaro Sunrise", "The Workday Release", "Sara Bareilles",
    ],
    "民谣与独立",
    "慵懒放松",
    ("工作学习",),
)

# 8. 乡村与蓝调
_reg(
    [
        "Morgan Wallen", "Luke Combs", "Zach Bryan", "Chris Stapleton", "Johnny Cash",
        "John Denver", "Dolly Parton", "Shania Twain", "Kacey Musgraves", "Carrie Underwood",
        "Keith Urban", "Tim McGraw", "Blake Shelton", "Noah Kahan", "Alison Krauss",
        "Jim Reeves", "Sugarland", "Josh Turner", "B.B. King", "Eric Clapton", "Sheryl Crow",
    ],
    "乡村与蓝调",
    "慵懒放松",
    ("适合开车",),
)

# 9. 古风与国风
_reg(
    [
        "许嵩", "河图", "银临", "音频怪物", "双笙（陈元汐）", "双笙", "等什么君(邓寓君)",
        "等什么君", "排骨教主", "西瓜JUN", "KBShinya", "以冬", "伦桑", "锦零",
        "霍尊", "李玉刚", "贰婶", "三无MarBlue",
    ],
    "古风与国风",
    "温暖抒情",
    (),
)

# 10. 纯音乐与器乐
_reg(
    list(INSTRUMENTAL_ARTISTS),
    "纯音乐与器乐",
    "慵懒放松",
    ("工作学习",),
)
# 史诗配乐偏燃向动感
for _a in ("Two Steps From Hell", "Thomas Bergersen", "Hans Zimmer", "Maksim", "马克西姆", "2CELLOS", "Lindsey Stirling"):
    ARTIST_PROFILES[_a.lower()] = ("纯音乐与器乐", "燃向动感", ("工作学习",))

# 11. 华语主流温暖抒情大将（默认温暖抒情，单曲命中伤感/欢快标题会自动覆盖）
_reg(
    [
        "周杰伦", "林俊杰", "陈奕迅", "张学友", "王菲", "孙燕姿", "莫文蔚", "田馥甄",
        "杨丞琳", "李荣浩", "品冠", "范玮琪", "张杰", "刘惜君", "陈楚生", "周深",
        "光良", "陈洁仪", "邓丽君", "那英", "王铮亮", "魏晨", "林志炫", "韩红",
        "张韶涵", "张靓颖", "周传雄", "陈小春", "林忆莲", "谭咏麟", "李克勤",
        "陈慧娴", "陈百强", "张国荣", "梅艳芳", "容祖儿", "Twins", "谢安琪", "林家谦",
        "MC 张天赋", "周华健", "蔡琴", "孟庭苇", "齐秦", "费玉清", "罗大佑", "李宗盛",
    ],
    "流行",
    "温暖抒情",
    (),
)

# ---------- 单曲级版本 / 曲风 / 情绪细粒度规则（优先于歌手默认画像） ----------
EDM_TITLE_RE = re.compile(
    r"(\bRemix\b|\bEDM\b|\bHouse\b|\bDubstep\b|\bFuture Bass\b|\bPhonk\b|\bTechno\b|\bTrance\b|\bElectro\b|\bClub Mix\b|\bVIP Mix\b|\bRadio Edit\b|\bExtended Mix\b|\bProgressive\b|\bHardstyle\b|电音版|DJ版|蹦迪版|\(DJ\))",
    re.I,
)
RAP_TITLE_RE = re.compile(
    r"(\bRap\b|\bHip[- ]?Hop\b|\bTrap\b|\bFreestyle\b|\bCypher\b|\bDrill\b|\bBoom Bap\b|说唱版|饶舌)",
    re.I,
)
JAZZ_CHILL_TITLE_RE = re.compile(
    r"(\bLo-?Fi\b|\bChillout\b|\bChill Mix\b|\bBossa Nova\b|\bJazz\b|\bCity Pop\b|\bSynthwave\b|\bDowntempo\b|\bAmbient\b|轻音乐|助眠|学习纯音)",
    re.I,
)
ACOUSTIC_TITLE_RE = re.compile(
    r"(\bAcoustic\b|\bUnplugged\b|木吉他|不插电|吉他弹唱|原声弹唱)",
    re.I,
)
DARK_TITLE_RE = re.compile(
    r"(\bMidnight\b|\bAfter Hours\b|\bDark\b|\bNightmare\b|\bShadow\b|\bShadows\b|\bDemon\b|\bDemons\b|\bGhost\b|\bSin\b|\bSins\b|\bWicked\b|\bObsessed\b|\bPoison\b|\bSlowed\b|\bReverb\b|\bNoir\b|\bVampire\b|\bPsycho\b|\bHaunted\b|\bNumb\b|\bBlackhole\b|\bCreepin'?\b|\bDevil\b|\bVillain\b|\bMonster\b|\bAbyss\b|\bToxic\b|\bHollow\b|\bInsane\b|\bVoid\b|\bTemptation\b|午夜|暗夜|黑夜|迷幻|微醺|沉沦|堕落|深渊|魅影)",
    re.I,
)
DRIVE_ENERGETIC_TITLE_RE = re.compile(
    r"(\bBeliever\b|\bThunder\b|\bRadioactive\b|\bUnstoppable\b|\bLegends Never Die\b|\bRise\b|\bPower\b|\bEnergy\b|\bIgnite\b|\bFire\b|\bFaded\b|\bSpectre\b|\bLevels\b|\bWake Me Up\b|\bAnimals\b|\bTitanium\b|\bCenturies\b|\bHigh Hopes\b|\bDrive\b|\bSpeed\b|\bTurbo\b|\bSped Up\b|\bAdrenaline\b|\bWarrior\b|\bChampion\b|\bInvincible\b|\bRiot\b|\bBeast\b|\bSavage\b|\bHighway\b|\bNitro\b|离开地球表面|派对动物|倔强|海阔天空|红日|光辉岁月|活着VIVA|逆战|孤勇者|本草纲目)",
    re.I,
)
GUFENG_TITLE_RE = re.compile(
    r"(青花瓷|东风破|兰亭序|发如雪|红尘客栈|烟花易冷|千里之外|菊花台|清明雨上|庐州月|断桥残雪|山水之间|牵丝戏|赤伶|锦鲤抄|清明上河图|吹梦到西洲|大鱼|探窗|辞九门回忆|戏腔|古风|琵琶|古筝|长安|江南烟雨)"
)

UPBEAT_TITLE_RE = re.compile(
    r"(\bHappy\b|\bLucky\b|\bSunny\b|\bSummer\b|\bSweet\b|\bHoney\b|\bSmile\b|\bJump\b|\bShake\b|\bDance\b|\bParty\b|\bFunk\b|\bDisco\b|\bGolden Hour\b|\bGood Day\b|\bSunroof\b|\bUptown\b|\bSugar\b|\bLevitating\b|\bEspresso\b|\bAPT\.?\b|\bDynamite\b|\bSexy\b|\bRoly\b|\bChu\b|\bDarling\b|\bBUBIBU\b|\bAlive\b|\bSunshine\b|\bSparkle\b|\bWeekend\b|\bParadise\b|\bGood Vibes\b|\bFeel Good\b|\bBest Day\b|뿜뿜|두근두근|爱你|睫毛弯弯|彩虹的微笑|DaDaDa|舞娘|日不落|看我72变|爱情三十六计|布拉格广场|大艺术家|精舞门|爱的主打歌|快乐崇拜|不得不爱|双人舞|爱啦啦|呆头鸟|甜甜的|告白气球|牛仔很忙|阳光宅男|麦芽糖|园游会|简单爱|可爱女人|不潮不用花钱|小酒窝|盖世英雄|花田错|心中的日月|改变自己|恋爱ing|私奔到月球|终结孤单|尬车|失恋阵线联盟|护花使者|半点心|碌卡|我们万岁|重口味|恋爱为何物|处处吻|花花宇宙|大日子|失忆周末|小玩意|好好恋爱|找自己|小镇姑娘|爱很简单|就是爱你|Susan说|春风吹|Love Song|Singalongsong|BB88|私奔|自由|爱我别走|干杯|小情歌|无与伦比的美丽|旅行的意义|鱼仔|早安晨之美|我在人民广场吃炸鸡|有点甜|小星星|一笑倾城|万有引力|心愿便利贴|恶作剧|非你莫属|专属天使|夏天的风|暖暖|宁夏|小手拉大手|燕尾蝶|第一天|绿光|神奇|欧若拉|素颜|有何不可|早安|快乐|甜蜜|开心|心跳|欢喜|糖果|泡泡)",
    re.I,
)

# 仅保留明确双字及以上伤感词组或经典伤感曲名（绝不用高频单字）
SAD_TITLE_RE = re.compile(
    r"(眼泪|心痛|悲伤|绝望|分手|再见|离开|寂寞|孤独|遗憾|后悔|失去|失恋|难过|难舍|舍不得|错过|放手|无能为力|不值得|残忍|荒凉|孤单|委屈|体面|成全|淘汰|倒带|搁浅|说好的幸福呢|安静|退后|最长的电影|可惜没如果|修炼爱情|她说|背对背拥抱|学不会|消愁|像我这样的人|人质|听海|剪爱|连名带姓|解脱|空白格|达尔文|说谎|残酷月光|浪费|演员|丑八怪|你还要我怎样|认真的雪|年少有为|不将就|匆匆那年|红豆|容易受伤的女人|暗涌|暧昧|忽然之间|阴天|盛夏的果实|当你老了|这世界那么多人|喜帖街|囍帖街|钟无艳|富士山下|最佳损友|十年|好久不见|不要说话|阴天快乐|人来人往|于心有愧|七百年后|一丝不挂|浮夸|苦瓜|单车|沙龙|陀飞轮|K歌之王|不如不见|可惜我是水瓶座|少女的祈祷|再见二丁目|野孩子|小城大事|七友|好心分手|电灯胆|无赖|爱得太迟|必杀技|爱与诚|闭目入神|到此为止|你瞒我瞒|够钟|人非草木|只是太爱你|吻得太逼真|断点|情书|她来听我的演唱会|我真的受伤了|如果这都不算爱|一路上有你|遥远的她|李香兰|秋意浓|一生何求|偏偏喜欢你|千千阙歌|飘雪|人生何处不相逢|讲不出再见|一直很安静|寻人启事|小半|理想三旬|逝年|少年锦时|成都|南山南|安和桥|斑马|董小姐|莉莉安|\bSad\b|\bUnhappy\b|\bCrying\b|\bTears\b|\bHeartbreak\b|\bHeartbroken\b|\bBroken\b|\bLonely\b|\bGoodbye\b|\bHurt\b|\bHurts\b|\bWithout You\b|\bMiss You\b|\bStill Love You\b|\bLet You Go\b|\bFalling Apart\b|\bToo Late\b|\bAll Alone\b|\bShattered\b|\bDrowning\b|\bScars\b|\b7 Years\b|Someone You Loved|When You're Gone|Make You Feel My Love|She Used To Be Mine|You're Somebody Else|Stay With Me|Too Good At Goodbyes|울컥)",
    re.I,
)

# ---------- 网易云官方音乐百科标准标签映射（有限官方词表，零单曲歌名硬编码） ----------
# 1. 官方二级曲风关键词 -> 本项目 11 曲风枚举（按特异度从高到低匹配）
WIKI_GENRE_RULES: Tuple[Tuple[Tuple[str, ...], str], ...] = (
    (("KPop", "K-Pop", "流行舞曲", "舞曲", "Disco", "迪斯科"), "舞曲与K-Pop"),
    (("嘻哈", "说唱", "Rap", "Hip-Hop", "Trap", "Drill"), "说唱与Hip-Hop"),
    (("R&B", "节奏布鲁斯", "灵魂", "Soul", "放克", "Funk"), "R&B与灵魂"),
    (("缓拍", "氛围电子", "轻电子", "Lo-Fi", "爵士", "Jazz", "Bossa", "香颂", "City Pop", "拉丁"), "爵士与轻电子"),
    (("电子", "电音", "EDM", "House", "Techno", "Trance", "Dubstep", "Future Bass", "Synth"), "电音与EDM"),
    (("摇滚", "朋克", "金属", "后摇", "英伦", "乐队"), "摇滚与乐队"),
    (("乡村", "蓝调", "布鲁斯", "Blues", "Country"), "乡村与蓝调"),
    (("国风", "古风", "中国风", "戏曲", "中国传统"), "古风与国风"),
    (("轻音乐", "古典", "新世纪", "器乐", "钢琴", "纯音乐", "世界音乐"), "纯音乐与器乐"),
    (("民谣", "另类/独立", "另类流行", "独立流行", "独立民谣", "独立", "另类"), "民谣与独立"),
    (("流行", "Pop"), "流行"),
)

# 2. 官方推荐标签 -> 6 档情绪枚举（采用加权计分，避免单标签误偏）
WIKI_MOOD_SCORES: Dict[str, Tuple[str, int]] = {
    # 燃向动感
    "活力": ("燃向动感", 3),
    "热血励志": ("燃向动感", 4),
    "热血": ("燃向动感", 4),
    "兴奋": ("燃向动感", 3),
    "狂欢": ("燃向动感", 3),
    "燃": ("燃向动感", 4),
    "动感": ("燃向动感", 3),
    "运动": ("燃向动感", 3),
    "健身": ("燃向动感", 3),
    "蹦迪": ("燃向动感", 3),
    "劲爆": ("燃向动感", 3),
    "震撼": ("燃向动感", 3),
    "史诗": ("燃向动感", 3),
    "霸气": ("燃向动感", 3),
    # 暗黑氛围
    "暗黑": ("暗黑氛围", 4),
    "迷幻": ("暗黑氛围", 4),
    "颓废": ("暗黑氛围", 3),
    "性感": ("暗黑氛围", 3),
    "魅惑": ("暗黑氛围", 3),
    "微醺": ("暗黑氛围", 3),
    "酒吧": ("暗黑氛围", 2),
    "深夜": ("暗黑氛围", 3),
    "夜晚": ("暗黑氛围", 2),
    "压抑": ("暗黑氛围", 3),
    "诡异": ("暗黑氛围", 4),
    # 深情伤感
    "悲伤": ("深情伤感", 4),
    "抑郁": ("深情伤感", 4),
    "苦情": ("深情伤感", 4),
    "伤感": ("深情伤感", 4),
    "失恋": ("深情伤感", 4),
    "心碎": ("深情伤感", 4),
    "感伤": ("深情伤感", 3),
    "虐心": ("深情伤感", 3),
    "孤独": ("深情伤感", 2),
    "寂寞": ("深情伤感", 3),
    "思念": ("深情伤感", 2),
    # 轻快日常
    "欢快": ("轻快日常", 4),
    "甜蜜": ("轻快日常", 3),
    "开心": ("轻快日常", 4),
    "快乐": ("轻快日常", 4),
    "俏皮": ("轻快日常", 3),
    "可爱": ("轻快日常", 3),
    "清新": ("轻快日常", 3),
    "元气": ("轻快日常", 3),
    "明快": ("轻快日常", 3),
    "轻松": ("轻快日常", 2),
    "活泼": ("轻快日常", 3),
    "夏日": ("轻快日常", 2),
    "旅游": ("轻快日常", 2),
    # 慵懒放松
    "放松": ("慵懒放松", 3),
    "平静": ("慵懒放松", 3),
    "助眠": ("慵懒放松", 4),
    "学习": ("慵懒放松", 3),
    "工作": ("慵懒放松", 3),
    "阅读": ("慵懒放松", 3),
    "咖啡馆": ("慵懒放松", 3),
    "午休": ("慵懒放松", 3),
    "冥想": ("慵懒放松", 4),
    "舒缓": ("慵懒放松", 3),
    "慵懒": ("慵懒放松", 4),
    "惬意": ("慵懒放松", 3),
    "安静": ("慵懒放松", 3),
    # 温暖抒情
    "治愈": ("温暖抒情", 3),
    "温暖": ("温暖抒情", 3),
    "浪漫": ("温暖抒情", 2),
    "感动": ("温暖抒情", 2),
    "温柔": ("温暖抒情", 3),
    "深情": ("温暖抒情", 2),
    "怀旧": ("温暖抒情", 1),
    "KTV": ("温暖抒情", 1),
}

# 3. 官方推荐标签 -> 场景标签映射
WIKI_SCENE_MAP: Dict[str, str] = {
    "深夜": "深夜氛围",
    "夜晚": "深夜氛围",
    "微醺": "深夜氛围",
    "酒吧": "深夜氛围",
    "开车": "适合开车",
    "驾车": "适合开车",
    "兜风": "适合开车",
    "学习": "工作学习",
    "工作": "工作学习",
    "阅读": "工作学习",
    "助眠": "工作学习",
    "午休": "工作学习",
    "专注": "工作学习",
    "运动": "运动健身",
    "健身": "运动健身",
    "跑步": "运动健身",
    "二次元": "二次元/游戏",
    "ACG": "二次元/游戏",
    "动漫": "二次元/游戏",
    "游戏": "二次元/游戏",
}

WIKI_OST_REAL_RE = re.compile(r"(电影|电视剧|网剧|动画|动漫|番剧|游戏|主题曲|片头曲|片尾曲|原声)", re.I)
WIKI_ACG_RE = re.compile(r"(二次元|动画|动漫|番剧|游戏|ACG)", re.I)

# 兼容旧引用集合
FOLK_INDIE_ARTISTS = {a for a, (g, _, _) in ARTIST_PROFILES.items() if g == "民谣与独立"}
ROCK_BAND_LOWER = {a for a, (g, _, _) in ARTIST_PROFILES.items() if g == "摇滚与乐队"}
RNB_GROOVE_LOWER = {a for a, (g, _, _) in ARTIST_PROFILES.items() if g in ("R&B与灵魂", "说唱与Hip-Hop", "电音与EDM")}
WESTERN_ACOUSTIC_LOWER = {a for a, (g, _, _) in ARTIST_PROFILES.items() if g == "乡村与蓝调"}
LIVELY_ARTISTS_LOWER = {a for a, (_, m, _) in ARTIST_PROFILES.items() if m == "轻快日常"}
ENERGETIC_LOWER = {a for a, (_, m, _) in ARTIST_PROFILES.items() if m == "燃向动感"}
CHILL_LOWER = {a for a, (_, m, _) in ARTIST_PROFILES.items() if m == "慵懒放松"}
