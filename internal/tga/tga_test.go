package tga

import (
	"bytes"
	"image/png"
	"os"
	"testing"
)

func TestDecodeUncompressed24BitTGA(t *testing.T) {
	// 2x1 uncompressed 24-bit BGR TGA, top-to-bottom
	hdr := make([]byte, 18)
	hdr[2] = 2  // uncompressed true-color
	hdr[12] = 2 // width = 2
	hdr[14] = 1 // height = 1
	hdr[16] = 24
	hdr[17] = 0x20 // top-left origin
	pixels := []byte{
		0x10, 0x20, 0x30, // BGR -> R=0x30, G=0x20, B=0x10
		0xFF, 0x00, 0x80, // BGR -> R=0x80, G=0x00, B=0xFF
	}
	img, err := Decode(bytes.NewReader(append(hdr, pixels...)))
	if err != nil {
		t.Fatalf("Decode: %v", err)
	}
	if img.Bounds().Dx() != 2 || img.Bounds().Dy() != 1 {
		t.Fatalf("unexpected bounds: %v", img.Bounds())
	}
	r, g, b, a := img.At(0, 0).RGBA()
	if uint8(r>>8) != 0x30 || uint8(g>>8) != 0x20 || uint8(b>>8) != 0x10 || uint8(a>>8) != 0xFF {
		t.Fatalf("unexpected pixel(0,0): %d,%d,%d,%d", r>>8, g>>8, b>>8, a>>8)
	}
}

func TestDecodeRealGameTGAIfProvided(t *testing.T) {
	p := os.Getenv("ROCKOON_TEST_TGA")
	if p == "" {
		t.Skip("set ROCKOON_TEST_TGA to test decoding a real Ballance TGA")
	}
	f, err := os.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	img, err := Decode(f)
	if err != nil {
		t.Fatalf("Decode real TGA: %v", err)
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatalf("png encode: %v", err)
	}
	t.Logf("Decoded real TGA %dx%d -> %d bytes PNG", img.Bounds().Dx(), img.Bounds().Dy(), out.Len())
}
