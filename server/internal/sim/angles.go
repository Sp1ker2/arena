package sim

import "math"

// 256 directions instead of any angle: a table is the same in every language.
var Cos, Sin = table(math.Cos), table(math.Sin)

func table(f func(float64) float64) (t [256]int) {
	for i := range t {
		t[i] = int(math.Round(f(float64(i)*math.Pi/128) * 1024))
	}
	return t
}

// Direction is the closest of the 256 directions.
func Direction(dx, dy int) uint8 {
	return uint8(int(math.Round(math.Atan2(float64(dy), float64(dx))*128/math.Pi)) & 255)
}
