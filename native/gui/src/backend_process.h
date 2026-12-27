#pragma once
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace tuim {

class BackendProcess {
 public:
  using LineCallback = std::function<void(std::string)>;

  BackendProcess() = default;
  ~BackendProcess();

  BackendProcess(const BackendProcess&) = delete;
  BackendProcess& operator=(const BackendProcess&) = delete;

  /// Launches tuimspeak-core (packaged binary or bun dev entrypoint) forwarding extra CLI args.
  bool Start(const std::vector<std::string>& forwardArgs, LineCallback onLine, LineCallback onError = nullptr);

  /// Thread-safe write of one JSON line to backend stdin.
  bool Send(const std::string& jsonLine);

  /// Cleanly shuts down the backend process and joins reader threads.
  void Stop();

  bool IsRunning() const { return running_.load(); }

 private:
  void ReaderLoop(int fd, LineCallback cb, bool isStdout);

  int pid_ = -1;
  int stdin_fd_ = -1;
  int stdout_fd_ = -1;
  int stderr_fd_ = -1;
  std::atomic<bool> running_{false};
  std::mutex write_mu_;
  std::thread stdout_thread_;
  std::thread stderr_thread_;
};

}  // namespace tuim
