#include <AppCore/App.h>
#include <AppCore/Dialogs.h>
#include <AppCore/Window.h>
#include <Ultralight/DOM.h>
#include <Ultralight/JS.h>
#include <Ultralight/KeyCodes.h>

#include "backend_process.h"
#include "platform_mac.h"

#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace ultralight;

namespace {

std::string EscapeJsonString(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 8);
  for (unsigned char c : input) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string MapHoldKey(const KeyEvent& evt) {
  const int vk = evt.virtual_key_code;
  if (vk >= KeyCodes::GK_F1 && vk <= KeyCodes::GK_F12) {
    return "f" + std::to_string(vk - KeyCodes::GK_F1 + 1);
  }
  if (vk == KeyCodes::GK_SPACE) {
    if (evt.modifiers & KeyEvent::kMod_CtrlKey) return "ctrl+space";
    if (evt.modifiers & KeyEvent::kMod_AltKey) return "alt+space";
  }
  return {};
}

// Extracts top-level `"type":"theme"` and `"theme":"..."` from backend NDJSON without a heavy JSON parser.
std::string ExtractThemeEvent(const std::string& line) {
  if (line.find(R"("type":"theme")") == std::string::npos) return {};
  if (line.find(R"("theme":"dark")") != std::string::npos) return "dark";
  if (line.find(R"("theme":"light")") != std::string::npos) return "light";
  if (line.find(R"("theme":"auto")") != std::string::npos) return "auto";
  return {};
}

void SyncTrayFromStateLine(const std::string& line) {
  if (line.find(R"("type":"state")") == std::string::npos) return;
  bool micMuted = line.find(R"("micMuted":true)") != std::string::npos;
  bool speakerMuted = line.find(R"("speakerMuted":true)") != std::string::npos;
  bool connected = line.find(R"("status":"connected")") != std::string::npos;
  tuim::UpdateMacTrayState(micMuted, speakerMuted, connected);
}

}  // namespace

class TuimSpeakApp : public WindowListener {
  RefPtr<App> app_;
  RefPtr<Window> window_;
  RefPtr<Panel> panel_;
  js::API api_{"tsNative"};
  dom::Triggers dom_triggers_;
  dom::Element root_elem_;
  tuim::BackendProcess backend_;
  std::vector<std::string> args_;
  bool dom_ready_ = false;
  bool quitting_ = false;
  std::string current_theme_ = "auto";
  std::string active_hold_key_;

 public:
  explicit TuimSpeakApp(std::vector<std::string> args) : args_(std::move(args)) {
    Settings settings;
    settings.developer_name = "TuimSpeak";
    settings.app_name = "TuimSpeak";
    settings.file_system_path = "./assets/";

    app_ = App::Create(settings);

    window_ = Window::Create(
        app_->main_monitor(),
        1220,
        780,
        false,
        WindowFlags::CustomChrome | WindowFlags::Resizable | WindowFlags::Maximizable | WindowFlags::Hidden);
    window_->SetTitle("TuimSpeak");
    window_->SetWindowButtons(WindowButtons::All);
    window_->MoveToCenter();
    window_->set_listener(this);
    window_->SetBackdrop(BackdropMaterial::Window);

    ViewConfig viewConfig = window_->default_view_config();
    viewConfig.is_transparent = true;
    panel_ = window_->AddPanel({}, viewConfig);

    BindNativeAPI();

    // Install native macOS top-left menu bar, menu bar tray icon, Dock reopen & minimize/hide support
    tuim::SetupMacAppIntegration(
        window_->native_handle(),
        tuim::MacAppCallbacks{
            .onShortcut = [this](std::string action) {
              app_->PostTask([this, action = std::move(action)]() { api_.Emit("shortcut", action); });
            },
            .onToggleMic = [this]() { backend_.Send(R"({"cmd":"toggleMic","args":{}})"); },
            .onToggleSpeaker = [this]() { backend_.Send(R"({"cmd":"toggleSpeaker","args":{}})"); },
            .onConnectBookmark = [this](int index, bool replaceActive) {
              backend_.Send(
                  std::string(R"({"cmd":"connectBookmark","args":{"index":)") +
                  std::to_string(index) +
                  R"(,"replaceActive":)" + (replaceActive ? "true" : "false") + "}}");
            },
            .onBookmarkCurrent = [this]() { backend_.Send(R"({"cmd":"bookmarkSession","args":{}})"); },
            .onShowWindow = [this]() {
              if (window_) {
                if (window_->is_minimized()) window_->Restore();
                window_->Show();
              }
            },
            .onHideWindow = [this]() {
              if (window_) {
                window_->Hide();
              }
            },
            .onWindowMouseDown = [this](double x, double y) {
              std::string pos = "mousedown:" + std::to_string(static_cast<int>(x)) + "," + std::to_string(static_cast<int>(y));
              app_->PostTask([this, pos = std::move(pos)]() { api_.Emit("shortcut", pos); });
            },
            .onQuit = [this]() {
              app_->PostTask([this]() { QuitCleanly(); });
            },
        });

    dom_triggers_.OnDOMReady([this](dom::Document doc) {
      root_elem_ = doc.documentElement();
      dom_ready_ = true;
      ApplyPlatformChrome();
      ApplyTheme(current_theme_);
      api_.Emit("micPermission", tuim::GetMicrophoneAuthStatus());
      backend_.Send(R"({"cmd":"getState"})");
    });

    bool apiOk = api_.AttachTo(panel_->view().get());
    bool domOk = dom_triggers_.AttachTo(panel_->view().get());
    if (apiOk && domOk) {
      panel_->view()->LoadURL("file:///index.html");
    }

    // Request macOS microphone permission proactively if not yet determined.
    if (tuim::GetMicrophoneAuthStatus() == "not_determined") {
      tuim::RequestMicrophoneAccess([this](std::string status) {
        api_.Emit("micPermission", status);
      });
    }

    // Start backend process
    backend_.Start(
        args_,
        [this](std::string line) {
          std::string theme = ExtractThemeEvent(line);
          if (!theme.empty()) {
            app_->PostTask([this, theme]() { ApplyTheme(theme); });
          }
          SyncTrayFromStateLine(line);
          if (line.find(R"("type":"bookmarks")") != std::string::npos) {
            tuim::UpdateMacBookmarksFromJson(line);
          }
          api_.Emit("backend", line);
        },
        [](std::string errLine) {
          std::cerr << "[tuimspeak-core] " << errLine << "\n";
        });

    window_->ShowWhenReady();
  }

  ~TuimSpeakApp() override {
    tuim::TeardownMacAppIntegration();
    backend_.Stop();
    if (panel_ && panel_->view()) {
      dom_triggers_.DetachFrom(panel_->view().get());
    }
  }

  void QuitCleanly() {
    if (quitting_) return;
    quitting_ = true;
    tuim::TeardownMacAppIntegration();
    backend_.Stop();
    app_->Quit();
  }

  void BindNativeAPI() {
    api_["platform"] = "macos";
    api_["version"] = "0.2.0";

    api_.DefineEvent<std::string>("backend", js::Param("payload"));
    api_.DefineEvent<std::string>("micPermission", js::Param("status"));
    api_.DefineEvent<std::string>("shortcut", js::Param("action"));

    api_.Bind(
        "send",
        [this](std::string cmd, std::string argsJson) {
          std::string safeArgs = argsJson.empty() ? "{}" : argsJson;
          std::string line = std::string(R"({"cmd":")") + EscapeJsonString(cmd) + R"(","args":)" + safeArgs + "}";
          return backend_.Send(line);
        },
        js::Param("cmd"),
        js::Param("argsJson"));

    api_.Bind(
        "pickFile",
        [](std::string title, bool directoriesOnly, std::string extensionsCsv) {
          return tuim::ShowOpenFileDialog(title, directoriesOnly, extensionsCsv);
        },
        js::Param("title"),
        js::Param("directoriesOnly"),
        js::Param("extensionsCsv"));

    api_.Bind(
        "saveFile",
        [](std::string title, std::string defaultName) {
          return tuim::ShowSaveFileDialog(title, defaultName);
        },
        js::Param("title"),
        js::Param("defaultName"));

    api_.Bind(
        "copyText",
        [](std::string text) {
          tuim::CopyToClipboard(text);
        },
        js::Param("text"));

    api_.Bind(
        "openUrl",
        [](std::string url) {
          return tuim::OpenExternalURL(url);
        },
        js::Param("url"));

    api_.Bind(
        "revealPath",
        [](std::string path) {
          return tuim::RevealInFinder(path);
        },
        js::Param("path"));

    api_.Bind("micPermissionStatus", []() {
      return tuim::GetMicrophoneAuthStatus();
    });

    api_.Bind("requestMicPermission", [this]() {
      tuim::RequestMicrophoneAccess([this](std::string status) {
        api_.Emit("micPermission", status);
      });
    });

    api_.Bind(
        "setTheme",
        [this](std::string theme) {
          ApplyTheme(theme);
        },
        js::Param("theme"));

    api_.Bind(
        "showAlert",
        [](std::string title, std::string message) {
          ShowMessageBox(title.c_str(), message.c_str(), DialogIcon::Info, ButtonType::OK);
        },
        js::Param("title"),
        js::Param("message"));

    api_.Bind("quit", [this]() { QuitCleanly(); });
  }

  void ApplyPlatformChrome() {
    if (!dom_ready_) return;
    if (!window_->window_control_bounds().IsEmpty()) {
      window_->SetWindowControlInset(18, 13.5);
      Rect controls = window_->window_control_bounds();
      root_elem_.classList.add("native-controls");
      root_elem_.style.setProperty("--controls-clearance", std::to_string(static_cast<int>(controls.right) + 14) + "px");
      window_->SetHitTestRegions(nullptr, 0);
    }
  }

  void ApplyTheme(const std::string& name) {
    current_theme_ = name;
    ColorScheme scheme = name == "light" ? ColorScheme::Light
                       : name == "dark"  ? ColorScheme::Dark
                                         : ColorScheme::Auto;
    BackdropTheme backdropTheme = name == "light" ? BackdropTheme::Light
                                : name == "dark"  ? BackdropTheme::Dark
                                                  : BackdropTheme::Auto;
    window_->SetBackdrop(BackdropMaterial::Window, {.theme = backdropTheme});
    panel_->view()->set_preferred_color_scheme(scheme);
    if (dom_ready_) {
      root_elem_.dataset["theme"] = name.c_str();
    }
  }

  bool OnKeyEvent(Window* /*window*/, const KeyEvent& evt) override {
    if (evt.is_auto_repeat) return true;

    // Native press/release tracking for Push-to-Talk and Whisper hold keys (F1..F12, Ctrl+Space, Alt+Space)
    if (evt.type == KeyEvent::kType_RawKeyDown) {
      std::string key = MapHoldKey(evt);
      if (!key.empty()) {
        if (key == "f1") {
          api_.Emit("shortcut", "help");
        } else if (key == "f2") {
          api_.Emit("shortcut", "settings");
        } else {
          active_hold_key_ = key;
          backend_.Send(std::string(R"({"cmd":"holdKey","args":{"key":")") + key + R"(","action":"press"}})");
        }
      }
    } else if (evt.type == KeyEvent::kType_KeyUp) {
      std::string key = MapHoldKey(evt);
      if (!key.empty() && key != "f1" && key != "f2") {
        if (active_hold_key_ == key) active_hold_key_.clear();
        backend_.Send(std::string(R"({"cmd":"holdKey","args":{"key":")") + key + R"(","action":"release"}})");
      } else if (!active_hold_key_.empty() && evt.virtual_key_code == KeyCodes::GK_SPACE) {
        // Modifier released before Space
        std::string held = active_hold_key_;
        active_hold_key_.clear();
        backend_.Send(std::string(R"({"cmd":"holdKey","args":{"key":")") + held + R"(","action":"release"}})");
      }
    }
    return true;
  }

  void OnWindowStateChanged(Window* window, WindowState state) override {
    if (window == window_.get() && dom_ready_) {
      root_elem_.classList.toggle("is-maximized", state == WindowState::Maximized);
    }
  }

  void OnActivationChanged(Window* window, bool active) override {
    if (window == window_.get()) {
      if (dom_ready_) {
        root_elem_.classList.toggle("is-inactive", !active);
      }
      if (!active) active_hold_key_.clear();
      backend_.Send(std::string(R"({"cmd":"windowFocus","args":{"focused":)") + (active ? "true" : "false") + "}}");
    }
  }

  void OnClose(Window* window) override {
    if (window == window_.get()) {
      if (quitting_) {
        backend_.Stop();
        app_->Quit();
      } else {
        // Keep voice connection alive in background when closing the window
        tuim::HideMainWindow(window_->native_handle());
      }
    }
  }

  void Run() { app_->Run(); }
};

int main(int argc, char** argv) {
  std::vector<std::string> args;
  for (int i = 1; i < argc; ++i) {
    args.emplace_back(argv[i]);
  }
  TuimSpeakApp app(std::move(args));
  app.Run();
  return 0;
}
