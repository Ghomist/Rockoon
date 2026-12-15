#pragma once

// 录屏模块的公共小工具。录屏全部跑在自己的线程上，不碰 Virtools 对象。

#include <windows.h>
#include <wrl/client.h>

#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <vector>

namespace rec {

using Microsoft::WRL::ComPtr;

/** 录屏线程往游戏线程报信（游戏里弹消息 / 写日志），由 RockoonIO 在 OnProcess 里取出 */
enum class LogLevel { Info, Warn, Error };
using LogFn = std::function<void(LogLevel, const std::string&)>;

inline std::string HrText(HRESULT hr) {
	char buf[32];
	sprintf_s(buf, "0x%08lX", static_cast<unsigned long>(hr));
	return buf;
}

inline std::wstring Utf8ToWide(const std::string& s) {
	if (s.empty()) return L"";
	int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
	std::wstring out(n, L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
	return out;
}

inline std::string WideToUtf8(const std::wstring& s) {
	if (s.empty()) return "";
	int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0, nullptr, nullptr);
	std::string out(n, '\0');
	WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n, nullptr, nullptr);
	return out;
}

/** QueryPerformanceCounter → 微秒 */
inline int64_t NowUs() {
	static const int64_t freq = [] {
		LARGE_INTEGER f;
		QueryPerformanceFrequency(&f);
		return f.QuadPart;
	}();
	LARGE_INTEGER c;
	QueryPerformanceCounter(&c);
	return (int64_t)((double)c.QuadPart * 1000000.0 / (double)freq);
}

/** 墙上时间（Unix 毫秒），用于回放缓冲的时间轴 */
inline int64_t UnixMs() {
	FILETIME ft;
	GetSystemTimeAsFileTime(&ft);
	ULARGE_INTEGER u;
	u.LowPart = ft.dwLowDateTime;
	u.HighPart = ft.dwHighDateTime;
	return (int64_t)(u.QuadPart / 10000ULL) - 11644473600000LL;
}

/** Windows 版本号（RtlGetVersion 不受兼容性清单影响） */
inline DWORD WindowsBuild() {
	using Fn = LONG(WINAPI*)(OSVERSIONINFOW*);
	static DWORD build = [] {
		OSVERSIONINFOW v{sizeof(v)};
		if (auto fn = (Fn)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion"))
			fn(&v);
		return v.dwMajorVersion >= 10 ? v.dwBuildNumber : 0;
	}();
	return build;
}

/** 给线程起名（调试器里好认）；老系统没有这个 API 就算了 */
inline void NameThread(const wchar_t* name) {
	using Fn = HRESULT(WINAPI*)(HANDLE, PCWSTR);
	static auto fn = (Fn)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "SetThreadDescription");
	if (fn) fn(GetCurrentThread(), name);
}

/** 本线程按物理像素算窗口坐标（游戏进程多半不感知 DPI） */
inline void UsePhysicalPixels() {
	using Fn = DPI_AWARENESS_CONTEXT(WINAPI*)(DPI_AWARENESS_CONTEXT);
	static auto fn = (Fn)GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetThreadDpiAwarenessContext");
	if (fn) fn(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
}

/** 某个 DLL 里有没有某个导出（录屏的系统组件都是延迟加载，调用前先确认存在，缺了会直接崩） */
inline bool HasExport(const wchar_t* dll, const char* name) {
	HMODULE m = LoadLibraryExW(dll, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
	return m && GetProcAddress(m, name);
}

/** 录屏要的系统组件是否齐全（Windows 10 1903+；Wine 上通常不齐） */
inline bool RuntimeAvailable() {
	static bool ok = WindowsBuild() >= 18362 &&
		HasExport(L"d3d11.dll", "CreateDirect3D11DeviceFromDXGIDevice") &&
		HasExport(L"mfplat.dll", "MFCreateDXGIDeviceManager") &&
		HasExport(L"mfplat.dll", "MFCreateDXGISurfaceBuffer") &&
		HasExport(L"combase.dll", "RoGetActivationFactory") &&
		HasExport(L"dwmapi.dll", "DwmGetWindowAttribute") &&
		HasExport(L"dxgi.dll", "CreateDXGIFactory1");
	return ok;
}

/** crc32（IEEE），回放缓冲的记录校验用；Go 侧用 hash/crc32.ChecksumIEEE 对得上 */
uint32_t Crc32(const void* data, size_t size, uint32_t crc = 0);

} // namespace rec
