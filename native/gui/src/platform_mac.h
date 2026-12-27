#pragma once
#include <functional>
#include <string>

namespace tuim {

struct MacAppCallbacks {
  std::function<void(std::string)> onShortcut;
  std::function<void()> onToggleMic;
  std::function<void()> onToggleSpeaker;
  std::function<void(int, bool)> onConnectBookmark;
  std::function<void()> onBookmarkCurrent;
  std::function<void()> onShowWindow;
  std::function<void()> onHideWindow;
  std::function<void(double, double)> onWindowMouseDown;
  std::function<void()> onQuit;
};

/// Returns the directory containing the running executable (e.g. TuimSpeak.app/Contents/MacOS).
std::string GetExecutableDir();

/// Returns the bundle Resources directory (e.g. TuimSpeak.app/Contents/Resources), or empty if not bundled.
std::string GetResourcesDir();

/// Returns macOS microphone TCC authorization status: "authorized", "denied", "restricted", or "not_determined".
std::string GetMicrophoneAuthStatus();

/// Requests macOS microphone access asynchronously via AVFoundation.
/// Calls `onResult` with the resulting status string (may fire on an arbitrary queue).
void RequestMicrophoneAccess(std::function<void(std::string)> onResult);

/// Installs native macOS Main Menu Bar (TuimSpeak, Connections, Bookmarks, Self, Edit, Window, Help),
/// top-right menu bar tray icon (NSStatusItem), Dock icon reopen handler, and minimize/hide-to-background.
void SetupMacAppIntegration(void* nsWindowHandle, MacAppCallbacks callbacks);

/// Updates live tray & Self menu checkmarks for mic/speaker mute and connection state.
void UpdateMacTrayState(bool micMuted, bool speakerMuted, bool connected);

/// Updates the native macOS Bookmarks menu items from a backend `"type":"bookmarks"` JSON event.
void UpdateMacBookmarksFromJson(const std::string& jsonLine);

/// Brings the main window back from minimized or hidden state and focuses it.
void ShowMainWindow(void* nsWindowHandle);

/// Hides the main window to the background without disconnecting active voice sessions.
void HideMainWindow(void* nsWindowHandle);

/// Minimizes the main window into the macOS Dock.
void MinimizeMainWindow(void* nsWindowHandle);

/// Removes tray icon and AppleEvent handler before app exit.
void TeardownMacAppIntegration();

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
