package logos

import "strings"

// abroad are large companies listed outside the US that Wikidata has without
// their code, or twice: by exchange, the code and the website. Each picture was
// looked at.
var abroad = map[string]string{
	"HKEX":       "00005=hsbc.co.uk 01024=kuaishou.com 09618=jd.com 09898=weibo.com",
	"KRX":        "005930=samsung.com 012330=mobis.com 028260=samsungcnt.com 034730=sk-inc.com 042700=hanmisemi.com 055550=shinhangroup.com",
	"TSE":        "8306=mufg.jp",
	"SSE":        "601857=petrochinaintl.com.hk 601138=fii-foxconn.com 688111=wps.cn 688256=cambricon.com",
	"SZSE":       "300274=sungrowpower.com 300760=mindray.com",
	"NSE":        "NESTLEIND=nestle.in",
	"BMFBOVESPA": "SUZB3=suzano.com.br",
}

// The same companies by other symbols.
func init() {
	own["GOOGL"] = own["GOOG"]
	own["HSBC"] = "site:hsbc.co.uk"
	own["WB"] = "site:weibo.com"
	// The icon of its site is cut off.
	own["INFY"] = "file:Infosys_logo.svg;Public_domain"
	own["NSE:INFY"] = own["INFY"]
	own["HKEX:09988"] = own["BABA"]
	own["KRX:000660"] = "site:news.skhynix.com"
	for exchange, list := range abroad {
		for _, x := range strings.Fields(list) {
			code, site, _ := strings.Cut(x, "=")
			own[exchange+":"+code] = "site:" + site
		}
	}
}
