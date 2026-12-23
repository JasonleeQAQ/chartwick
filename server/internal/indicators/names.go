package indicators

import (
	"strconv"

	"candle/pine"
)

func plotStyleName(style int) string {
	switch style {
	case pine.StyleLine:
		return "line"
	case pine.StyleLineBr:
		return "linebr"
	case pine.StyleStep:
		return "step"
	case pine.StyleStepDiamond:
		return "stepdiamond"
	case pine.StyleStepBr:
		return "stepbr"
	case pine.StyleHistogram:
		return "histogram"
	case pine.StyleColumns:
		return "columns"
	case pine.StyleCircles:
		return "circles"
	case pine.StyleCross:
		return "cross"
	case pine.StyleArea:
		return "area"
	case pine.StyleAreaBr:
		return "areabr"
	default:
		return "line"
	}
}

func lineStyleName(style int) string {
	switch style {
	case pine.LineDashed:
		return "dashed"
	case pine.LineDotted:
		return "dotted"
	case pine.LineArrowLeft:
		return "arrow_left"
	case pine.LineArrowRight:
		return "arrow_right"
	case pine.LineArrowBoth:
		return "arrow_both"
	default:
		return "solid"
	}
}

func extendName(ext int) string {
	switch ext {
	case pine.ExtendLeft:
		return "left"
	case pine.ExtendRight:
		return "right"
	case pine.ExtendBoth:
		return "both"
	default:
		return "none"
	}
}

func shapeStyleName(style int) string {
	switch style {
	case pine.ShapeTriangleUp:
		return "triangleup"
	case pine.ShapeTriangleDown:
		return "triangledown"
	case pine.ShapeCircle:
		return "circle"
	case pine.ShapeCross:
		return "cross"
	case pine.ShapeXCross:
		return "xcross"
	case pine.ShapeArrowUp:
		return "arrowup"
	case pine.ShapeArrowDown:
		return "arrowdown"
	case pine.ShapeLabelUp:
		return "labelup"
	case pine.ShapeLabelDown:
		return "labeldown"
	case pine.ShapeSquare:
		return "square"
	case pine.ShapeDiamond:
		return "diamond"
	case pine.ShapeFlag:
		return "flag"
	case pine.ShapeChar:
		return "char"
	default:
		return "circle"
	}
}

func labelStyleName(style int) string {
	switch style {
	case pine.LabelNone:
		return "none"
	case pine.LabelCenter:
		return "center"
	case pine.LabelLeft:
		return "left"
	case pine.LabelRight:
		return "right"
	case pine.LabelUpperLeft:
		return "upperleft"
	case pine.LabelUpperRight:
		return "upperright"
	case pine.LabelLowerLeft:
		return "lowerleft"
	case pine.LabelLowerRight:
		return "lowerright"
	case pine.LabelOutline:
		return "outline"
	default:
		return shapeStyleName(style)
	}
}

func locationName(loc int) string {
	switch loc {
	case pine.LocAboveBar:
		return "abovebar"
	case pine.LocBelowBar:
		return "belowbar"
	case pine.LocTop:
		return "top"
	case pine.LocBottom:
		return "bottom"
	case pine.LocAbsolute:
		return "absolute"
	default:
		return "abovebar"
	}
}

func sizeName(sz int) string {
	switch sz {
	case 1:
		return "tiny"
	case 2:
		return "small"
	case 3:
		return "normal"
	case 4:
		return "large"
	case 5:
		return "huge"
	}
	if sz > 5 { // points
		return strconv.Itoa(min(sz, 200))
	}
	return "auto"
}

func alignName(a int) string {
	switch a {
	case pine.AlignLeft:
		return "left"
	case pine.AlignRight:
		return "right"
	}
	return "center"
}

func vAlignName(a int) string {
	switch a {
	case pine.AlignTop:
		return "top"
	case pine.AlignBottom:
		return "bottom"
	}
	return "center"
}

func positionName(p int) string {
	names := [...]string{
		pine.PosTopLeft: "top_left", pine.PosTopCenter: "top_center", pine.PosTopRight: "top_right",
		pine.PosMiddleLeft: "middle_left", pine.PosMiddleCenter: "middle_center", pine.PosMiddleRight: "middle_right",
		pine.PosBottomLeft: "bottom_left", pine.PosBottomCenter: "bottom_center", pine.PosBottomRight: "bottom_right",
	}
	if p >= 0 && p < len(names) {
		return names[p]
	}
	return "top_right"
}
