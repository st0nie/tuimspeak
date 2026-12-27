cmake_minimum_required(VERSION 3.20)
project(TuimSpeak VERSION 0.2.0 LANGUAGES CXX OBJCXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_OBJCXX_STANDARD 20)
set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)

find_package(Ultralight REQUIRED)

add_executable(TuimSpeak MACOSX_BUNDLE
  src/main.cpp
  src/backend_process.cpp
  src/platform_mac.mm
)

target_link_libraries(TuimSpeak PRIVATE
  Ultralight::AppCore
  "-framework Cocoa"
  "-framework Carbon"
  "-framework AVFoundation"
  "-framework UniformTypeIdentifiers"
)

set_target_properties(TuimSpeak PROPERTIES
  MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_SOURCE_DIR}/Info.plist"
  MACOSX_BUNDLE_GUI_IDENTIFIER "com.tuimspeak.macos"
  MACOSX_BUNDLE_BUNDLE_NAME "TuimSpeak"
  MACOSX_BUNDLE_BUNDLE_VERSION "${PROJECT_VERSION}"
  MACOSX_BUNDLE_SHORT_VERSION_STRING "${PROJECT_VERSION}"
  XCODE_ATTRIBUTE_CLANG_ENABLE_OBJC_ARC "YES"
)

set_source_files_properties(src/platform_mac.mm PROPERTIES
  COMPILE_OPTIONS "-fobjc-arc"
)

ultralight_copy_runtime_files(TuimSpeak)

# Copy macOS AppIcon.icns & Assets.car into TuimSpeak.app/Contents/Resources/
set(APP_ICON_ICNS "${CMAKE_CURRENT_SOURCE_DIR}/resources/AppIcon.icns")
if(EXISTS "${APP_ICON_ICNS}")
  add_custom_command(TARGET TuimSpeak POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:TuimSpeak>/Resources"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
      "${APP_ICON_ICNS}"
      "$<TARGET_BUNDLE_CONTENT_DIR:TuimSpeak>/Resources/AppIcon.icns"
  )
endif()
set(APP_ASSETS_CAR "${CMAKE_CURRENT_SOURCE_DIR}/resources/Assets.car")
if(EXISTS "${APP_ASSETS_CAR}")
  add_custom_command(TARGET TuimSpeak POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:TuimSpeak>/Resources"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
      "${APP_ASSETS_CAR}"
      "$<TARGET_BUNDLE_CONTENT_DIR:TuimSpeak>/Resources/Assets.car"
  )
endif()

# Copy built web UI assets into TuimSpeak.app/Contents/Resources/assets
set(GUI_ASSETS_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../gui/dist")
if(EXISTS "${GUI_ASSETS_DIR}")
  add_custom_command(TARGET TuimSpeak POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:TuimSpeak>/Resources/assets"
    COMMAND ${CMAKE_COMMAND} -E copy_directory
      "${GUI_ASSETS_DIR}"
      "$<TARGET_BUNDLE_CONTENT_DIR:TuimSpeak>/Resources/assets"
  )
endif()
