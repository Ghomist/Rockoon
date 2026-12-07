package tga

import (
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"io"
)

// Decode decodes a TGA image (uncompressed or RLE, 8/16/24/32-bit true-color or grayscale).
func Decode(r io.Reader) (image.Image, error) {
	var hdr [18]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, fmt.Errorf("tga: read header: %w", err)
	}

	idLen := int(hdr[0])
	colorMapType := hdr[1]
	imageType := hdr[2]
	colorMapLen := int(binary.LittleEndian.Uint16(hdr[5:7]))
	colorMapDepth := int(hdr[7])
	width := int(binary.LittleEndian.Uint16(hdr[12:14]))
	height := int(binary.LittleEndian.Uint16(hdr[14:16]))
	bpp := int(hdr[16])
	descriptor := hdr[17]

	if width <= 0 || height <= 0 {
		return nil, fmt.Errorf("tga: invalid dimensions %dx%d", width, height)
	}
	if idLen > 0 {
		if _, err := io.CopyN(io.Discard, r, int64(idLen)); err != nil {
			return nil, err
		}
	}
	if colorMapType != 0 && colorMapLen > 0 {
		cmBytes := colorMapLen * ((colorMapDepth + 7) / 8)
		if _, err := io.CopyN(io.Discard, r, int64(cmBytes)); err != nil {
			return nil, err
		}
	}

	bytesPerPixel := (bpp + 7) / 8
	if bytesPerPixel < 1 || bytesPerPixel > 4 {
		return nil, fmt.Errorf("tga: unsupported bpp %d", bpp)
	}

	pixelCount := width * height
	raw := make([]byte, pixelCount*bytesPerPixel)

	switch imageType {
	case 2, 3: // uncompressed true-color or grayscale
		if _, err := io.ReadFull(r, raw); err != nil {
			return nil, fmt.Errorf("tga: read pixels: %w", err)
		}
	case 10, 11: // RLE true-color or grayscale
		var pkt [1]byte
		var px [4]byte
		written := 0
		for written < pixelCount {
			if _, err := io.ReadFull(r, pkt[:]); err != nil {
				return nil, fmt.Errorf("tga: read rle packet: %w", err)
			}
			count := int(pkt[0]&0x7F) + 1
			if written+count > pixelCount {
				count = pixelCount - written
			}
			if pkt[0]&0x80 != 0 {
				if _, err := io.ReadFull(r, px[:bytesPerPixel]); err != nil {
					return nil, fmt.Errorf("tga: read rle pixel: %w", err)
				}
				for i := 0; i < count; i++ {
					copy(raw[(written+i)*bytesPerPixel:], px[:bytesPerPixel])
				}
			} else {
				if _, err := io.ReadFull(r, raw[written*bytesPerPixel:(written+count)*bytesPerPixel]); err != nil {
					return nil, fmt.Errorf("tga: read raw run: %w", err)
				}
			}
			written += count
		}
	default:
		return nil, fmt.Errorf("tga: unsupported image type %d", imageType)
	}

	topToBottom := (descriptor & 0x20) != 0
	rightToLeft := (descriptor & 0x10) != 0
	isGray := imageType == 3 || imageType == 11

	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for row := 0; row < height; row++ {
		dstY := row
		if !topToBottom {
			dstY = height - 1 - row
		}
		for col := 0; col < width; col++ {
			dstX := col
			if rightToLeft {
				dstX = width - 1 - col
			}
			off := (row*width + col) * bytesPerPixel
			var c color.NRGBA
			if isGray {
				v := raw[off]
				a := uint8(255)
				if bytesPerPixel >= 2 {
					a = raw[off+1]
				}
				c = color.NRGBA{R: v, G: v, B: v, A: a}
			} else {
				switch bytesPerPixel {
				case 2:
					v := binary.LittleEndian.Uint16(raw[off : off+2])
					r5 := uint8((v >> 10) & 0x1F)
					g5 := uint8((v >> 5) & 0x1F)
					b5 := uint8(v & 0x1F)
					c = color.NRGBA{
						R: (r5 << 3) | (r5 >> 2),
						G: (g5 << 3) | (g5 >> 2),
						B: (b5 << 3) | (b5 >> 2),
						A: 255,
					}
				case 3:
					c = color.NRGBA{R: raw[off+2], G: raw[off+1], B: raw[off], A: 255}
				case 4:
					c = color.NRGBA{R: raw[off+2], G: raw[off+1], B: raw[off], A: raw[off+3]}
				default:
					v := raw[off]
					c = color.NRGBA{R: v, G: v, B: v, A: 255}
				}
			}
			img.SetNRGBA(dstX, dstY, c)
		}
	}
	return img, nil
}
