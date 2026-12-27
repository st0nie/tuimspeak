#pragma once
#include <functional>
#include <string>

namespace tuim {

/// Returns the directory containing the running executable (e.g. TuimSpeak.app/Contents/MacOS).
std::string GetExecutableDir();

/// Returns the bundle Resources directory (e.g. TuimSpeak.app/Contents/Resources), or empty if not bundled.
std::string GetResourcesDir();

/// Returns macOS microphone TCC authorization status: "authorized", "denied", "restricted", or "not_determined".
std::string GetMicrophoneAuthStatus();

/// Requests macOS microphone access asynchronously via AVFoundation.
/// Calls `onResult` with the resulting status string (may fire on an arbitrary queue).
void RequestMicrophoneAccess(std::function<void(std::string)> onResult);

/// Opens a native macOS NSOpenPanel and returns the chosen path, or empty string if canceled.
/// `extensionsCsv` is optional comma-separated extensions like "ini,txt".
std::string ShowOpenFileDialog(const std::string& title, bool directoriesOnly, const std::string& extensionsCsv);

/// Opens a native macOS NSSavePanel and returns the chosen path, or empty string if canceled.
std::string ShowSaveFileDialog(const std::string& title, const std::string& defaultName);

/// Copies UTF-8 text into the macOS system pasteboard.
void CopyToClipboard(const std::string& text);

/// Opens an external http/https/ts3server URL in the default macOS application.
bool OpenExternalURL(const std::string& url);

/// Reveals a file or directory in Finder.
bool RevealInFinder(const std::string& path);

}  // namespace tuim
