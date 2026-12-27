#include "platform_mac.h"

#import <AVFoundation/AVFoundation.h>
#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <mach-o/dyld.h>

#include <filesystem>
#include <sstream>
#include <vector>

namespace tuim {

static std::string FromNSString(NSString* s) {
  if (!s) return {};
  const char* utf8 = [s UTF8String];
  return utf8 ? std::string(utf8) : std::string();
}

static NSString* ToNSString(const std::string& s) {
  return [NSString stringWithUTF8String:s.c_str()];
}

static std::string ExpandTilde(const std::string& path) {
  if (path.empty() || path[0] != '~') return path;
  NSString* expanded = [ToNSString(path) stringByExpandingTildeInPath];
  return FromNSString(expanded);
}

std::string GetExecutableDir() {
  uint32_t size = 0;
  _NSGetExecutablePath(nullptr, &size);
  std::string buf(size, '\0');
  if (_NSGetExecutablePath(buf.data(), &size) != 0) return ".";
  std::filesystem::path p = std::filesystem::weakly_canonical(std::filesystem::path(buf.c_str()));
  return p.parent_path().string();
}

std::string GetResourcesDir() {
  @autoreleasepool {
    NSString* res = [[NSBundle mainBundle] resourcePath];
    return FromNSString(res);
  }
}

static std::string AuthStatusToString(AVAuthorizationStatus status) {
  switch (status) {
    case AVAuthorizationStatusAuthorized: return "authorized";
    case AVAuthorizationStatusDenied: return "denied";
    case AVAuthorizationStatusRestricted: return "restricted";
    case AVAuthorizationStatusNotDetermined: return "not_determined";
  }
  return "not_determined";
}

std::string GetMicrophoneAuthStatus() {
  @autoreleasepool {
    AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    return AuthStatusToString(status);
  }
}

void RequestMicrophoneAccess(std::function<void(std::string)> onResult) {
  @autoreleasepool {
    AVAuthorizationStatus current = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (current == AVAuthorizationStatusAuthorized || current == AVAuthorizationStatusDenied || current == AVAuthorizationStatusRestricted) {
      if (onResult) onResult(AuthStatusToString(current));
      return;
    }
    auto cb = std::make_shared<std::function<void(std::string)>>(std::move(onResult));
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
      if (cb && *cb) {
        (*cb)(granted ? "authorized" : "denied");
      }
    }];
  }
}

std::string ShowOpenFileDialog(const std::string& title, bool directoriesOnly, const std::string& extensionsCsv) {
  @autoreleasepool {
    NSOpenPanel* panel = [NSOpenPanel openPanel];
    [panel setTitle:ToNSString(title.empty() ? (directoriesOnly ? "Choose Folder" : "Choose File") : title)];
    [panel setCanChooseFiles:!directoriesOnly];
    [panel setCanChooseDirectories:directoriesOnly];
    [panel setAllowsMultipleSelection:NO];
    [panel setCanCreateDirectories:directoriesOnly];

    if (!directoriesOnly && !extensionsCsv.empty()) {
      NSMutableArray<UTType*>* types = [NSMutableArray array];
      std::stringstream ss(extensionsCsv);
      std::string ext;
      while (std::getline(ss, ext, ',')) {
        if (ext.empty()) continue;
        UTType* t = [UTType typeWithFilenameExtension:ToNSString(ext)];
        if (t) [types addObject:t];
      }
      if ([types count] > 0) {
        [panel setAllowedContentTypes:types];
      }
    }

    NSModalResponse result = [panel runModal];
    if (result == NSModalResponseOK) {
      NSURL* url = [panel URL];
      return FromNSString([url path]);
    }
    return {};
  }
}

std::string ShowSaveFileDialog(const std::string& title, const std::string& defaultName) {
  @autoreleasepool {
    NSSavePanel* panel = [NSSavePanel savePanel];
    [panel setTitle:ToNSString(title.empty() ? "Save File" : title)];
    if (!defaultName.empty()) {
      [panel setNameFieldStringValue:ToNSString(defaultName)];
    }
    [panel setCanCreateDirectories:YES];
    NSModalResponse result = [panel runModal];
    if (result == NSModalResponseOK) {
      NSURL* url = [panel URL];
      return FromNSString([url path]);
    }
    return {};
  }
}

void CopyToClipboard(const std::string& text) {
  @autoreleasepool {
    NSPasteboard* pb = [NSPasteboard generalPasteboard];
    [pb clearContents];
    [pb setString:ToNSString(text) forType:NSPasteboardTypeString];
  }
}

bool OpenExternalURL(const std::string& url) {
  @autoreleasepool {
    if (url.empty()) return false;
    NSURL* nsUrl = [NSURL URLWithString:ToNSString(url)];
    if (!nsUrl) return false;
    NSString* scheme = [[nsUrl scheme] lowercaseString];
    if (!([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"] || [scheme isEqualToString:@"mailto"])) {
      return false;
    }
    return [[NSWorkspace sharedWorkspace] openURL:nsUrl] == YES;
  }
}

bool RevealInFinder(const std::string& path) {
  @autoreleasepool {
    std::string expanded = ExpandTilde(path);
    if (expanded.empty()) return false;
    NSURL* url = [NSURL fileURLWithPath:ToNSString(expanded)];
    if (!url) return false;
    BOOL isDir = NO;
    if ([[NSFileManager defaultManager] fileExistsAtPath:[url path] isDirectory:&isDir]) {
      if (isDir) {
        return [[NSWorkspace sharedWorkspace] openURL:url] == YES;
      }
      [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[url]];
      return true;
    }
    return false;
  }
}

}  // namespace tuim
