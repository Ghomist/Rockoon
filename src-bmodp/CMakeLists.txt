cmake_minimum_required(VERSION 4.0)

project(RockoonIO)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)  # Set for clangd

add_subdirectory(3rd-party)

set(BML_DIR "${CMAKE_CURRENT_LIST_DIR}/3rd-party/BMLPlus/lib/cmake/BML")
set(VirtoolsSDK_DIR "${CMAKE_CURRENT_LIST_DIR}/3rd-party/Virtools-SDK-2.1/CMake")
find_package(BML REQUIRED)
find_package(VirtoolsSDK REQUIRED)

message(STATUS "BML_DIR=${BML_DIR}")
message(STATUS "VirtoolsSDK_DIR=${VirtoolsSDK_DIR}")

add_library(RockoonIO SHARED
			src/FramePacer.h
			src/FramePacer.cpp
			src/MapLoader.h
			src/MapLoader.cpp
			src/RockoonIO.h
			src/RockoonIO.cpp
			src/RecordingHooks.cpp
			src/rec/Common.h
			src/rec/Mp4Mux.h
			src/rec/Mp4Mux.cpp
			src/rec/Sinks.h
			src/rec/Sinks.cpp
			src/rec/VideoPipeline.h
			src/rec/VideoPipeline.cpp
			src/rec/AudioPipeline.h
			src/rec/AudioPipeline.cpp
			src/rec/Recorder.h
			src/rec/Recorder.cpp
)

# 录屏相关源文件含中文注释：按 UTF-8 读，免得在 GBK 系统上被当成双字节吞掉换行
set_source_files_properties(
	src/RecordingHooks.cpp
	src/rec/Mp4Mux.cpp
	src/rec/Sinks.cpp
	src/rec/VideoPipeline.cpp
	src/rec/AudioPipeline.cpp
	src/rec/Recorder.cpp
	PROPERTIES COMPILE_OPTIONS "/utf-8;/bigobj" COMPILE_DEFINITIONS "NOMINMAX"
)

target_include_directories(RockoonIO PRIVATE ${BML_INCLUDE_DIRS})
target_link_libraries(RockoonIO
	PUBLIC
	BML
	PRIVATE
	d3d11 dxgi dwmapi mfplat mfuuid wmcodecdspuuid mmdevapi ole32 oleaut32 runtimeobject shell32 delayimp
)

# 录屏用到的系统组件全部延迟加载：老系统 / Wine 上没有这些导出时 mod 照样能加载（地图加载等功能不受影响），
# 只有真正开始录制前才检查（rec::RuntimeAvailable）
target_link_options(RockoonIO PRIVATE
	/DELAYLOAD:d3d11.dll
	/DELAYLOAD:dxgi.dll
	/DELAYLOAD:dwmapi.dll
	/DELAYLOAD:mfplat.dll
	/DELAYLOAD:mmdevapi.dll
	/DELAYLOAD:api-ms-win-core-winrt-l1-1-0.dll
	/DELAYLOAD:api-ms-win-core-winrt-string-l1-1-0.dll
	/DELAYLOAD:api-ms-win-core-winrt-error-l1-1-1.dll
)
set_target_properties(RockoonIO PROPERTIES OUTPUT_NAME "RockoonIO")
set_target_properties(RockoonIO PROPERTIES SUFFIX ".bmodp")
# 测 AAC 编码器前置延迟的小工具（不随 mod 构建，见 tests/aac_priming.cpp）
add_executable(rec_aac_priming EXCLUDE_FROM_ALL tests/aac_priming.cpp)
target_compile_definitions(rec_aac_priming PRIVATE NOMINMAX)
target_compile_options(rec_aac_priming PRIVATE /utf-8)
