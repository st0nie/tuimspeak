#include "backend_process.h"
#include "platform_mac.h"

#include <csignal>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <iostream>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

namespace fs = std::filesystem;

namespace tuim {

namespace {

void SetCloExec(int fd) {
  int flags = fcntl(fd, F_GETFD);
  if (flags != -1) fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
}

std::string FindBunBinary() {
  if (const char* envBun = std::getenv("BUN_BIN"); envBun && fs::exists(envBun)) {
    return envBun;
  }
  const std::vector<std::string> candidates = {
      "/opt/homebrew/bin/bun",
      "/usr/local/bin/bun",
  };
  if (const char* home = std::getenv("HOME")) {
    fs::path p = fs::path(home) / ".bun" / "bin" / "bun";
    if (fs::exists(p)) return p.string();
  }
  for (const auto& c : candidates) {
    if (fs::exists(c)) return c;
  }
  return "bun";
}

std::string FindProjectRoot(const std::string& exeDir) {
  if (const char* envDir = std::getenv("TUIMSPEAK_PROJECT_DIR"); envDir && fs::exists(fs::path(envDir) / "src" / "main.ts")) {
    return envDir;
  }
  fs::path cur = fs::weakly_canonical(fs::path(exeDir));
  for (int i = 0; i < 8; ++i) {
    if (fs::exists(cur / "src" / "main.ts") && fs::exists(cur / "package.json")) {
      return cur.string();
    }
    if (!cur.has_parent_path() || cur == cur.parent_path()) break;
    cur = cur.parent_path();
  }
  fs::path cwd = fs::current_path();
  if (fs::exists(cwd / "src" / "main.ts")) return cwd.string();
  return {};
}

std::vector<std::string> BuildChildEnv(const std::string& exeDir) {
  std::vector<std::string> env;
  bool hasPath = false;
  bool hasConn = false;
  bool hasAudio = false;

  if (environ) {
    for (char** p = environ; *p; ++p) {
      std::string entry(*p);
      if (entry.rfind("PATH=", 0) == 0) {
        hasPath = true;
        entry = "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:" + entry.substr(5);
      } else if (entry.rfind("TUIMSPEAK_CONNECTOR_BIN=", 0) == 0) {
        hasConn = true;
      } else if (entry.rfind("TUIMSPEAK_AUDIO_BIN=", 0) == 0) {
        hasAudio = true;
      }
      env.push_back(std::move(entry));
    }
  }
  if (!hasPath) {
    env.push_back("PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin");
  }
  fs::path connPath = fs::path(exeDir) / "ts-connector";
  fs::path audioPath = fs::path(exeDir) / "tuim-audio";
  if (!hasConn && fs::exists(connPath)) {
    env.push_back("TUIMSPEAK_CONNECTOR_BIN=" + connPath.string());
  }
  if (!hasAudio && fs::exists(audioPath)) {
    env.push_back("TUIMSPEAK_AUDIO_BIN=" + audioPath.string());
  }
  return env;
}

}  // namespace

BackendProcess::~BackendProcess() {
  Stop();
}

bool BackendProcess::Start(const std::vector<std::string>& forwardArgs, LineCallback onLine, LineCallback onError) {
  if (running_.load()) return true;
  std::signal(SIGPIPE, SIG_IGN);

  const std::string exeDir = GetExecutableDir();
  std::vector<std::string> argvStrings;

  // 1. Explicit TUIMSPEAK_CORE_BIN override
  if (const char* envCore = std::getenv("TUIMSPEAK_CORE_BIN"); envCore && fs::exists(envCore)) {
    argvStrings.push_back(envCore);
  }
  // 2. Packaged binary beside TuimSpeak inside TuimSpeak.app/Contents/MacOS/tuimspeak-core
  else if (fs::exists(fs::path(exeDir) / "tuimspeak-core")) {
    argvStrings.push_back((fs::path(exeDir) / "tuimspeak-core").string());
  }
  // 3. Development fallback: run src/main.ts via bun
  else {
    std::string root = FindProjectRoot(exeDir);
    if (root.empty()) {
      if (onError) onError("Could not locate tuimspeak-core binary or project src/main.ts");
      return false;
    }
    argvStrings.push_back(FindBunBinary());
    argvStrings.push_back("run");
    argvStrings.push_back((fs::path(root) / "src" / "main.ts").string());
  }

  for (const auto& arg : forwardArgs) {
    if (arg.rfind("-psn_", 0) == 0) continue;
    argvStrings.push_back(arg);
  }

  int inPipe[2], outPipe[2], errPipe[2];
  if (pipe(inPipe) != 0 || pipe(outPipe) != 0 || pipe(errPipe) != 0) {
    if (onError) onError("Failed to create pipes for backend");
    return false;
  }
  SetCloExec(inPipe[0]);  SetCloExec(inPipe[1]);
  SetCloExec(outPipe[0]); SetCloExec(outPipe[1]);
  SetCloExec(errPipe[0]); SetCloExec(errPipe[1]);

  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, inPipe[0], STDIN_FILENO);
  posix_spawn_file_actions_adddup2(&actions, outPipe[1], STDOUT_FILENO);
  posix_spawn_file_actions_adddup2(&actions, errPipe[1], STDERR_FILENO);

  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  // Put child in its own process group and close every non-duped FD automatically.
  short flags = POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT;
  posix_spawnattr_setflags(&attr, flags);
  posix_spawnattr_setpgroup(&attr, 0);

  std::vector<char*> cargv;
  cargv.reserve(argvStrings.size() + 1);
  for (auto& s : argvStrings) cargv.push_back(s.data());
  cargv.push_back(nullptr);

  std::vector<std::string> envStrings = BuildChildEnv(exeDir);
  std::vector<char*> cenv;
  cenv.reserve(envStrings.size() + 1);
  for (auto& s : envStrings) cenv.push_back(s.data());
  cenv.push_back(nullptr);

  pid_t pid = -1;
  int rc = posix_spawnp(&pid, cargv[0], &actions, &attr, cargv.data(), cenv.data());

  posix_spawn_file_actions_destroy(&actions);
  posix_spawnattr_destroy(&attr);
  close(inPipe[0]);
  close(outPipe[1]);
  close(errPipe[1]);

  if (rc != 0) {
    close(inPipe[1]);
    close(outPipe[0]);
    close(errPipe[0]);
    if (onError) onError(std::string("posix_spawnp failed: ") + std::strerror(rc));
    return false;
  }

  pid_ = pid;
  stdin_fd_ = inPipe[1];
  stdout_fd_ = outPipe[0];
  stderr_fd_ = errPipe[0];
  running_.store(true);

  stdout_thread_ = std::thread(&BackendProcess::ReaderLoop, this, stdout_fd_, std::move(onLine), true);
  stderr_thread_ = std::thread(&BackendProcess::ReaderLoop, this, stderr_fd_, std::move(onError), false);
  return true;
}

void BackendProcess::ReaderLoop(int fd, LineCallback cb, bool isStdout) {
  std::string buffer;
  char chunk[8192];
  while (true) {
    ssize_t n = read(fd, chunk, sizeof(chunk));
    if (n <= 0) break;
    buffer.append(chunk, static_cast<size_t>(n));
    size_t pos = 0;
    while (true) {
      size_t nl = buffer.find('\n', pos);
      if (nl == std::string::npos) break;
      std::string line = buffer.substr(pos, nl - pos);
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (!line.empty() && cb) cb(std::move(line));
      pos = nl + 1;
    }
    if (pos > 0) buffer.erase(0, pos);
  }
  if (!buffer.empty() && cb) cb(std::move(buffer));
  close(fd);
  if (isStdout) {
    running_.store(false);
  }
}

bool BackendProcess::Send(const std::string& jsonLine) {
  std::lock_guard<std::mutex> lock(write_mu_);
  if (stdin_fd_ < 0 || !running_.load()) return false;
  std::string payload = jsonLine;
  if (payload.empty() || payload.back() != '\n') payload.push_back('\n');
  const char* data = payload.data();
  size_t remaining = payload.size();
  while (remaining > 0) {
    ssize_t n = write(stdin_fd_, data, remaining);
    if (n <= 0) return false;
    data += n;
    remaining -= static_cast<size_t>(n);
  }
  return true;
}

void BackendProcess::Stop() {
  if (pid_ <= 0) return;

  Send(R"({"cmd":"quit"})");

  {
    std::lock_guard<std::mutex> lock(write_mu_);
    if (stdin_fd_ >= 0) {
      close(stdin_fd_);
      stdin_fd_ = -1;
    }
  }

  // Wait up to 2s for graceful shutdown
  bool exited = false;
  for (int i = 0; i < 40; ++i) {
    int status = 0;
    pid_t r = waitpid(pid_, &status, WNOHANG);
    if (r == pid_ || r < 0) {
      exited = true;
      break;
    }
    usleep(50 * 1000);
  }
  if (!exited) {
    // Signal the entire backend process group so child helpers never linger.
    kill(-pid_, SIGTERM);
    for (int i = 0; i < 10; ++i) {
      int status = 0;
      pid_t r = waitpid(pid_, &status, WNOHANG);
      if (r == pid_ || r < 0) {
        exited = true;
        break;
      }
      usleep(50 * 1000);
    }
  }
  if (!exited) {
    kill(-pid_, SIGKILL);
    int status = 0;
    waitpid(pid_, &status, 0);
  }
  pid_ = -1;
  running_.store(false);

  if (stdout_thread_.joinable()) stdout_thread_.join();
  if (stderr_thread_.joinable()) stderr_thread_.join();
}

}  // namespace tuim
