package ballance

import (
	"sort"
	"testing"
)

func TestDx5PatchesWellFormed(t *testing.T) {
	type rng struct{ start, end int }
	ranges := make([]rng, 0, len(dx5Patches))
	for _, p := range dx5Patches {
		if len(p.old) != len(p.new) {
			t.Fatalf("patch at 0x%x length mismatch: old=%d new=%d", p.offset, len(p.old), len(p.new))
		}
		ranges = append(ranges, rng{p.offset, p.offset + len(p.old)})
	}
	sort.Slice(ranges, func(i, j int) bool { return ranges[i].start < ranges[j].start })
	for i := 1; i < len(ranges); i++ {
		if ranges[i-1].end > ranges[i].start {
			t.Fatalf("overlapping patches: [0x%x..0x%x) and [0x%x..0x%x)",
				ranges[i-1].start, ranges[i-1].end, ranges[i].start, ranges[i].end)
		}
	}
}
