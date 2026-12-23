package calendar

import "regexp"

// topics sort a figure by its name; the first that fits counts. The names are
// Chinese or, from the second source, English.
var topics = []struct {
	id    string
	words *regexp.Regexp
}{
	{"rates", regexp.MustCompile(`利率决|便利利率|政策利率|基金利率|存款利率|再融资利率|贷款利率|现金利率|回购利率|报价利率|贴现率|存款准备金|(?i:\b(funds|cash|bank|refinancing|repo|policy|prime|overnight|interest) rate\b)`)},
	{"energy", regexp.MustCompile(`EIA|API|钻井|原油|天然气|(?i:crude|natural gas|\brig\b)`)},
	{"housing", regexp.MustCompile(`房|新屋|成屋|营建|抵押|建筑|(?i:\bhomes?\b|housing|house|building|construction|mortgage|\bHPI\b|NAHB)`)},
	{"jobs", regexp.MustCompile(`就业|失业|工资|薪资|薪酬|职位|裁员|劳动力|劳工|工时|招聘|求才|(?i:employment|unemployment|payroll|jobless|jobs?\b|claim|earnings|wage|labou?r|participation)`)},
	{"consumer", regexp.MustCompile(`消费者(信心|现况|预期)|(?i:consumer (confidence|sentiment|climate))`)},
	{"prices", regexp.MustCompile(`CPI|PPI|物价|通胀|价格|平减指数|(?i:\bRPI\b|\bPCE price|price|inflation|deflator)`)},
	{"business", regexp.MustCompile(`PMI|ISM|景气|信心|联储|NFIB|领先|同步指标|观察家|现况|预期指数|商业活动|短观|订单差值|(?i:business|sentiment|index of|ZEW|\bifo\b|tankan|manufacturing index|leading)`)},
	{"trade", regexp.MustCompile(`贸易|出口|进口|经常帐|经常账|资本净流入|净买|外汇储备|(?i:trade|export|import|current account|reserves|TIC )`)},
	{"consumer", regexp.MustCompile(`零售|消费|个人收入|家庭|(?i:retail|consumer|spending|personal income)`)},
	{"growth", regexp.MustCompile(`GDP|GVA|工业|制造业|第三产业|产出|订单|库存|生产力|生产率|设备|投资|资本支出|销售|利润|装船|(?i:production|orders|inventor|sales|capacity|output|productivity)`)},
	{"money", regexp.MustCompile(`货币|M[0-4]|贷款|融资|信贷|预算|借款|收支|证券|支付|(?i:money|loan|credit|budget|borrowing|auction|lending)`)},
}

func topicOf(name string) string {
	for _, t := range topics {
		if t.words.MatchString(name) {
			return t.id
		}
	}
	return "other"
}

// countries are the codes of what the first source calls them. Its own codes
// are not those of ISO 3166: "DE" is Denmark.
var countries = map[string]string{
	"美国": "US", "中国": "CN", "欧元区": "EU", "欧盟": "EU", "日本": "JP", "英国": "GB", "德国": "DE", "法国": "FR", "意大利": "IT", "西班牙": "ES",
	"加拿大": "CA", "澳大利亚": "AU", "新西兰": "NZ", "瑞士": "CH", "瑞典": "SE", "挪威": "NO", "丹麦": "DK", "芬兰": "FI", "荷兰": "NL", "比利时": "BE",
	"奥地利": "AT", "爱尔兰": "IE", "葡萄牙": "PT", "希腊": "GR", "波兰": "PL", "捷克": "CZ", "匈牙利": "HU", "罗马尼亚": "RO", "土耳其": "TR", "俄罗斯": "RU",
	"乌克兰": "UA", "以色列": "IL", "沙特": "SA", "沙特阿拉伯": "SA", "阿联酋": "AE", "埃及": "EG", "南非": "ZA", "尼日利亚": "NG", "印度": "IN", "印尼": "ID",
	"印度尼西亚": "ID", "马来西亚": "MY", "泰国": "TH", "菲律宾": "PH", "越南": "VN", "新加坡": "SG", "韩国": "KR", "中国香港": "HK", "香港": "HK",
	"中国台湾": "TW", "台湾": "TW", "中国澳门": "MO", "巴西": "BR", "墨西哥": "MX", "阿根廷": "AR", "智利": "CL", "哥伦比亚": "CO", "秘鲁": "PE",
}

// currencies are the countries of those the second source names.
var currencies = map[string]string{
	"USD": "US", "EUR": "EU", "GBP": "GB", "JPY": "JP", "CNY": "CN", "CAD": "CA", "AUD": "AU", "NZD": "NZ", "CHF": "CH",
}
