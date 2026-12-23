package lang

import "maps"

// What the Pine engine says of a call or a word that does not fit.
func init() {
	maps.Copy(en, map[string]string{
		"%s 没有叫 %s 的参数，是不是 %s？":                              "%s has no argument named %s: is it %s?",
		"%s 没有叫 %s 的参数，它有 %s":                                "%s has no argument named %s, it has %s",
		"%s 没有参数":                                            "%s takes no arguments",
		"%s 只有一个参数":                                          "%s takes one argument only",
		"不认识 %s，是不是 %s？":                                     "Unknown %s: is it %s?",
		"Chartwick 不认识函数 %s，是不是 %s？":                           "Chartwick does not know the function %s: is it %s?",
		"Chartwick 认识版本 1 到 %d，这个脚本按版本 %d 来读":                  "Chartwick knows versions 1 to %d and reads this script as one of version %d",
		"%s 的参数 direction 要写 strategy.long 或 strategy.short": "%s's argument direction must be strategy.long or strategy.short",
		"map.new 的类型要写成 map.new<键的类型, 值的类型>()":               "write the types of map.new as map.new<key type, value type>()",
		"脚本同时留着的数组、矩阵、映射、点和对象太多：最多 %d 个，一共最多 %d MB": "the script holds too many arrays, matrices, maps, points and objects at a time: at most %d of them, and %d MB in all",
		"百分数 %v 要在 0 到 100 之间":                               "a percentage is from 0 to 100, not %v",
		"Chartwick 还没有磁贴（tile.*）；表格可以用 table.new 画在图上":         "Chartwick has no tiles (tile.*) yet: table.new draws a table on the chart",
		"没有叫 %s 的方法":                                         "there is no method named %s",
		"%s：这里放的是 %s，给的是 %s":                                 "%s: %s goes in here, not %s",
		"%s 的参数 %s 不能是 \"%s\"，可以是 %s":                        "%s's argument %s cannot be \"%s\", but one of %s",
		"%s 的参数 %s 不能是 \"%s\"，要写常量，如 %s":                     "%s's argument %s cannot be \"%s\": write a constant, as %s",
		"%s 的参数 %s 要是有限的数":                                   "%s's argument %s must be a finite number",
		"%s 的参数 %s 不能小于 %v":                                  "%s's argument %s cannot be less than %v",
		"%s 的参数 %s 要是固定的文字，不能随 K 线或设置变":                      "%s's argument %s must be fixed text, which changes neither from bar to bar nor with a setting",
		"%s 的参数 %s 要是固定的数，不能随 K 线或设置变":                       "%s's argument %s must be a fixed value, which changes neither from bar to bar nor with a setting",
		"%s 的参数 %s 要是固定的，或由设置决定，不能随 K 线变":                    "%s's argument %s must be fixed or set by an input: it cannot change from bar to bar",
		"%s 的默认值要是 options 里的一个":                             "%s's default must be one of its options",
		"%s 的默认值 %s 在 minval 到 maxval 之外":                    "%s's default %s is not from minval to maxval",
		"没有叫 %s 的货币":                                         "there is no currency %s",
		"时间格式里的 %s 没有意义：要原样写出的文字放在单引号里，如 yyyy-MM-dd'T'HH:mm": "%s means nothing in a time's format: put text to be written as it is in single quotes, as yyyy-MM-dd'T'HH:mm",
		"表格有 %d 列 %d 行，没有第 %v 列第 %v 行的格子（从 0 数起）":            "the table has %d columns and %d rows: there is no cell in column %v, row %v (counted from 0)",

		"%s 后面少了一个值":                "A value is missing after %s",
		"没有 %s：加减 1 要写成 x %s= 1":    "There is no %s: write x %s= 1",
		"比较两个值要用 ==，= 只用来声明变量":      "Compare two values with ==: = is for declaring a variable",
		"定义函数不写 %s，直接写 名字(参数) => …": "A function is defined without %s: name(arguments) => …",
		"声明变量不写 %s，直接写 名字 = 值":      "A variable is declared without %s: name = value",
		"%s 要写成 else if":            "Write else if in place of %s",
		"没有 return：函数最后一行的值就是它的结果":  "There is no return: a function gives the value of its last line",
		"Pine 不用 { }：代码块靠每行开头的四个空格": "Pine has no { }: a block is indented by four spaces",
		"“并且”要写成 and，不是 &&":         "Write and, not &&",
		"“或者”要写成 or，不是 ||":          "Write or, not ||",
		"行末不用分号；一行写几句时用逗号隔开":        "Lines end without a semicolon; statements on one line are parted by commas",
		"%s 是排版用的引号，代码里要用 \" 或 '":   "%s is a quote for print: write \" or '",
		"%s 是全角符号，要换成半角的":           "%s is a full-width character: write the plain one",
	})
}
