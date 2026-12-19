import { describe, expect, it } from 'vitest'
import { desktopNotices } from '../renderer/src/lib/desktopNotices'
import { ZH } from '../renderer/src/lib/i18n.zh'
import { JA } from './i18n.ja'

const HAN_RE = /[\u4e00-\u9fff]/
// Simplified-Chinese codepoints that are not standard Japanese shinjitai kanji.
const SIMPLIFIED_CHINESE_ONLY_RE =
  /[请该这还为发见开关门问时间车马鸟鱼买读听电脑网络线顾颜风飞饭饮馆验龙龟众优亿仅从价备传准击则刚创别劝办务动劳势医华协卫厅历压厌县双团围图圆坏块坚墙壮处夺奋奖妇妈婴孙宁宝审宪宽宾对寻导寿尔尘尝尽层岁岗岛岭峡币帅师帐带帮广庆库应庙废张弯弹归录彻径忆忧怀态总恶恼惊惧惨惯愤愿戏战户扩扫扬扰护报拟拥拦拧拨择挂挡挣挤挥捞损捡换据掷揽搁搂搅摄摆摇摊撑攒敌敛斋昼显晋晒晓晕暂杀杂权杨极构枢枣枫柜标栈栋栏树样档桥桦桩梦检楼槛樱橱欢欧歼殴毁毕汉汤沟沥沦沧沪泞泪泻泼泽洁洒浅浆浇浊测济浑浓涛涟涡涤润涧涨涩渊渐渔渗湾溃溅滚滞滤滥滨滩澜濑濒灿炉炽烁烂烛烦烧烩烫烬焕爱爷牵牺犹狭狮狱猎献环现琐琼瑶畅畴疗疮疯痉痒瘾癣皱盐监盖盗盘睁瞒瞩码砖砚础硕碍碱礼祷祸离积称秽税稳穷窃窍窑窜窝窥竖竞笔笺笼筛筝筹签简箩箫篓篮篱类粪粮紧纠红纤约级纪纬纯纱纲纳纵纶纷纸纹纺纽练组绅细织终绊绍经绑绒结绕绘给绚绝绞统绢绣继绩绪绫续绮绯绰绳维绵绷绸综绽绿缀缆缉缎缓缔缕编缘缚缝缠缩缴罗罚罢羁耸聂聋职联聪肃肠肤肾肿胀胁胆胫胶脏脐脓脱脸腻腾舆舰舱艰艳芜芦苇苍苏茎茧荆荐荚荞荡荣荧荫药莱莲获莹莺萝萤营萧萨蒋蓝蓟蔼蕴虏虑虚虽虾蚀蚁蚂蛎蛊蛮蛰蜕蜗蜡蝇蝉蝎衅衔补衬袄袅袜袭裆裤褛褴观规觅视觇览觉觊觎觑触誉誊计订讥讨让讪讫训议讯记讲讳讴讶讷许讹论讼讽设访诀证评诅识诈诉诊诋词诏译试诘诙诚诛诞诟诠诡询诣诤详诧诫诬误诰诱诲诳诵诸诹诺诽课诿谁调谄谅谆谈谊谋谌谍谎谏谐谑谒谓谔谕谗谘谙谚谛谜谟谢谣谤谥谦谧谨谩谪谬谭谱谴贝贞负贡财责贤败账货质贩贪贫贬购贮贯贰贱贲贴贵贷贸费贺贻贼贾贿赂赃资赈赊赋赌赎赏赐赔赖赘赚赛赞赠赢赵赶趋跃践跷跻踊踌踪躯轧轨轩转轮软轰轲轴轶轻轼载轿较辅辆辈辉辊辍辐辑输辕辖辗辙辞辩辫边辽达迁过迈运进远违连迟迩迹适选逊递逻遗遥邓邬邮邹邻郁郑郸酝酱酿释鉴针钉钊钒钓钗钙钝钞钟钠钢钥钦钧钨钩钮钯钰钱钳钴钵钻钼钽钾铀铁铂铃铅铆铋铎铐铜铝铠铡铢铣铤铨铬铭铮铰铲铳铵银铸铺链销锁锂锄锅锆锈锉锋锌锐锑锗错锚锡锢锣锤锥锦锭键锯锰锹锻镀镁镇镉镌镍镐镓镖镜镣镰镶长闪闭闯闰闲闷闸闹闺闻闽阀阁阂阅阉阐阑阔阖阙队阳阴阵阶际陆陇陈陕陨险随隐隶难雏雳雾霁霉霭靓靥韦韧韩韫韬韵页顶顷项须顽顿颁颂预颅领颇颈颊颌频颓颔颖颗题颚额颞颠颤颦颧飒飓飘飙飚饥饨饪饯饰饱饲饵饶饷饺饼饿馁馄馅馈馋馍馏馒驭驮驯驰驱驳驴驶驸驹驻驼驾驿骁骂骄骆骇骊骋骏骑骗骚骛骜骡骤髅髋鬓鱿鲁鲍鲑鲔鲜鲤鲫鲸鳄鳅鳌鳍鳗鳞鸠鸡鸢鸥鸦鸪鸭鸯鸳鸵鸽鸾鸿鹃鹅鹉鹊鹏鹑鹕鹦鹧鹫鹬鹭鹰麸黉黾龋龌无东乐]/

const VERBATIM_BRANDS = [
  'BotArk',
  'Muse',
  'Grok Bot',
  'Grok',
  'Cue',
  'Dot',
  'Hark',
  'Hermes',
  'Antigravity',
  'Gemini',
  'Orca',
  'Electron',
  'Slack',
  'DS Bot'
] as const

const BANNED_BRAND_TRANSLITERATIONS = /ミューズ|ハーク|エルメス|ヘルメス|反重力|ジェミニ|オルカ|シャチ|スラック|たるみスレッド/

function placeholders(text: string): string[] {
  return (text.match(/\{\{[^{}]+\}\}|\{[^{}]+\}|%[sdif]/g) ?? []).sort()
}

describe('Japanese dictionary (JA)', () => {
  it('keys entries by non-empty English source strings and returns non-empty Japanese values', () => {
    const entries = Object.entries(JA)
    expect(entries.length).toBeGreaterThan(2000)
    for (const [key, value] of entries) {
      expect(key.trim().length, `key ${JSON.stringify(key)}`).toBeGreaterThan(0)
      expect(HAN_RE.test(key), `Chinese-keyed entry ${JSON.stringify(key)}`).toBe(false)
      expect(key.startsWith('i18n|'), `orphan prefixed key ${JSON.stringify(key)}`).toBe(false)
      expect(typeof value).toBe('string')
      expect(value.trim().length, `empty value for ${JSON.stringify(key)}`).toBeGreaterThan(0)
      expect(SIMPLIFIED_CHINESE_ONLY_RE.test(value), `leftover Simplified Chinese in ${JSON.stringify(value)}`).toBe(false)
      if (key !== value && HAN_RE.test(key) === false && /[A-Za-z]{3}/.test(key) && HAN_RE.test(value)) {
        expect(value, `untranslated source copy for ${JSON.stringify(key)}`).not.toBe(key)
      }
    }
  })

  it('preserves placeholders exactly between each English key and its Japanese translation', () => {
    for (const [key, value] of Object.entries(JA)) {
      expect(placeholders(value), `placeholder mismatch for ${JSON.stringify(key)}`).toEqual(placeholders(key))
    }
  })

  it('preserves product and brand names verbatim without katakana transliteration or mistranslation', () => {
    for (const [key, value] of Object.entries(JA)) {
      expect(BANNED_BRAND_TRANSLITERATIONS.test(value), `transliterated brand in ${JSON.stringify(key)} -> ${JSON.stringify(value)}`).toBe(false)
      if (/\bCue\b/.test(key)) expect(value, `Cue transliterated in ${JSON.stringify(key)}`).not.toMatch(/キュー/)
      if (/\bDot\b/.test(key)) expect(value, `Dot transliterated in ${JSON.stringify(key)}`).not.toMatch(/ドット/)
      for (const brand of VERBATIM_BRANDS) {
        const pattern = new RegExp(`(?<![A-Za-z0-9_])${brand.replace(/\s+/g, '\\s+')}(?![A-Za-z0-9_])`)
        if (pattern.test(key)) {
          expect(value.includes(brand), `${brand} dropped in ${JSON.stringify(key)} -> ${JSON.stringify(value)}`).toBe(true)
        }
      }
    }
  })

  it('uses API/tool terminology instead of literal homophone mistranslations', () => {
    expect(JA[' Key']).toBe(' キー')
    expect(JA[' calls']).toBe(' 回呼び出し')
    expect(JA['Close']).toBe('閉じる')
    expect(JA['Save memory']).toBe('メモリを保存')
    expect(JA['No runs']).toBe('実行履歴なし')
    expect(JA['Require Electron']).toContain('Electron')
  })

  it('covers every English source key in the Simplified Chinese dictionary', () => {
    const missing = Object.keys(ZH).filter((key) => !HAN_RE.test(key) && !(key in JA))
    expect(missing).toEqual([])
  })

  it('covers every English notice template used by desktopNotice', () => {
    const missing = Object.values(desktopNotices).filter((en) => !(en in JA))
    expect(missing).toEqual([])
  })

  it('covers canvas badges, gallery filters, and turn progress labels', () => {
    for (const key of ['Code', 'Image', 'Docs', 'Images', 'Files', 'No reply', 'Room issue', 'Unread', 'Turn {0}/{1}']) {
      expect(JA[key], `missing ${key}`).toBeTruthy()
    }
  })
})
