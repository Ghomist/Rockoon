// 测 Media Foundation AAC 编码器的前置延迟（priming）：在第 48000 个采样起放一段 1 kHz 正弦，
// 编码成 ADTS，用 ffmpeg 解码后看声音实际从哪个采样开始。结果写进 AacEncoder::kPrimingSamples。
// 构建：cmake --build build --config Release --target rec_aac_priming（不随 mod 一起构建）
#include "../src/rec/AacEncoder.h"

#include <cmath>
#include <cstdio>
#include <vector>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "wmcodecdspuuid.lib")

namespace rec {
uint32_t Crc32(const void*, size_t, uint32_t) { return 0; }
}

int main(int argc, char** argv) {
	CoInitializeEx(nullptr, COINIT_MULTITHREADED);
	MFStartup(MF_VERSION, MFSTARTUP_LITE);
	rec::AacEncoder aac;
	std::string err;
	if (!aac.Init(err)) {
		printf("init failed: %s\n", err.c_str());
		return 1;
	}
	FILE* f = fopen(argc > 1 ? argv[1] : "priming.aac", "wb");
	auto out = [&](const uint8_t* p, size_t n) {
		size_t len = n + 7;
		uint8_t h[7] = {0xFF, 0xF1, 0x4C, (uint8_t)(0x80 | (len >> 11)), (uint8_t)((len >> 3) & 0xFF),
		                (uint8_t)(((len & 7) << 5) | 0x1F), 0xFC};
		fwrite(h, 1, 7, f);
		fwrite(p, 1, n, f);
	};
	const int total = 48000 * 3;
	std::vector<int16_t> pcm(total * 2, 0);
	for (int i = 48000; i < 48000 + 4800; ++i) {
		int16_t v = (int16_t)(20000 * std::sin(2 * 3.14159265 * 1000 * (i - 48000) / 48000.0));
		pcm[i * 2] = pcm[i * 2 + 1] = v;
	}
	// 按 10 ms 一块喂，和录制时一样
	for (int i = 0; i < total; i += 480)
		aac.Encode(pcm.data() + i * 2, 480, out);
	aac.Finish(out);
	fclose(f);
	printf("ok\n");
	return 0;
}
