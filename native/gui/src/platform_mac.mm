#include "platform_mac.h"

#import <AVFoundation/AVFoundation.h>
#import <Carbon/Carbon.h>
#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <mach-o/dyld.h>
#import <objc/runtime.h>

#include <filesystem>
#include <memory>
#include <sstream>
#include <vector>

@interface TuimMacController : NSObject <NSMenuDelegate, NSApplicationDelegate>
@property(nonatomic, weak) NSWindow* mainWindow;
@property(nonatomic, strong) NSStatusItem* statusItem;
@property(nonatomic, strong) NSMenuItem* trayToggleWindowItem;
@property(nonatomic, strong) NSMenuItem* trayStatusItem;
@property(nonatomic, strong) NSMenuItem* trayMicItem;
@property(nonatomic, strong) NSMenuItem* traySpkItem;
@property(nonatomic, strong) NSMenuItem* menuMicItem;
@property(nonatomic, strong) NSMenuItem* menuSpkItem;
@property(nonatomic, strong) NSMenu* bookmarksMenu;
@property(nonatomic, strong) NSMenuItem* menuBookmarkCurrentItem;
@property(nonatomic, assign) BOOL userHidWindow;
@property(nonatomic, strong) id mouseMonitor;
- (void)showMainWindow:(id)sender;
@end

namespace {
tuim::MacAppCallbacks g_callbacks;
TuimMacController* g_macController = nil;
BOOL g_reopenHookInstalled = NO;

typedef BOOL (*ReopenIMP)(id, SEL, NSApplication*, BOOL);
ReopenIMP g_origReopenIMP = nullptr;

static BOOL TuimSwizzledReopen(id self, SEL _cmd, NSApplication* app, BOOL hasVisibleWindows) {
  if (g_macController) {
    [g_macController showMainWindow:nil];
  }
  if (g_origReopenIMP) {
    return g_origReopenIMP(self, _cmd, app, hasVisibleWindows);
  }
  return YES;
}

static void InstallDockReopenHook() {
  if (g_reopenHookInstalled) return;
  id delegate = [NSApp delegate];
  if (!delegate) {
    [NSApp setDelegate:g_macController];
    g_reopenHookInstalled = YES;
    return;
  }
  if (delegate == g_macController) {
    g_reopenHookInstalled = YES;
    return;
  }
  Class cls = [delegate class];
  SEL sel = @selector(applicationShouldHandleReopen:hasVisibleWindows:);
  Method existing = class_getInstanceMethod(cls, sel);
  if (existing) {
    g_origReopenIMP = (ReopenIMP)method_setImplementation(existing, (IMP)TuimSwizzledReopen);
  } else {
    class_addMethod(cls, sel, (IMP)TuimSwizzledReopen, "B@:@B");
  }
  g_reopenHookInstalled = YES;
}

NSImage* CreateTrayTemplateImage() {
  NSImage* img = [NSImage imageWithSize:NSMakeSize(18, 18)
                                flipped:NO
                         drawingHandler:^BOOL(NSRect /*dstRect*/) {
                           [[NSColor blackColor] setStroke];
                           [[NSColor blackColor] setFill];

                           // Headset headband arch
                           NSBezierPath* arch = [NSBezierPath bezierPath];
                           [arch setLineWidth:1.85];
                           [arch setLineCapStyle:NSLineCapStyleRound];
                           [arch moveToPoint:NSMakePoint(3.4, 8.2)];
                           [arch lineToPoint:NSMakePoint(3.4, 9.6)];
                           [arch appendBezierPathWithArcWithCenter:NSMakePoint(9.0, 9.6)
                                                            radius:5.6
                                                        startAngle:180
                                                          endAngle:0
                                                         clockwise:YES];
                           [arch lineToPoint:NSMakePoint(14.6, 8.2)];
                           [arch stroke];

                           // Left & right ear cups
                           [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(2.1, 4.4, 2.7, 5.2)
                                                            xRadius:1.35
                                                            yRadius:1.35] fill];
                           [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(13.2, 4.4, 2.7, 5.2)
                                                            xRadius:1.35
                                                            yRadius:1.35] fill];

                           // 3 center voice bars
                           [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(6.5, 6.2, 1.25, 3.6)
                                                            xRadius:0.62
                                                            yRadius:0.62] fill];
                           [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(8.38, 4.6, 1.25, 6.8)
                                                            xRadius:0.62
                                                            yRadius:0.62] fill];
                           [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(10.25, 6.2, 1.25, 3.6)
                                                            xRadius:0.62
                                                            yRadius:0.62] fill];

                           return YES;
                         }];
  [img setTemplate:YES];
  return img;
}
}  // namespace

@implementation TuimMacController

- (void)showMainWindow:(id)sender {
  (void)sender;
  self.userHidWindow = NO;
  NSWindow* win = self.mainWindow;
  if (g_callbacks.onShowWindow) {
    g_callbacks.onShowWindow();
  }
  if (win) {
    if ([win isMiniaturized]) {
      [win deminiaturize:nil];
    }
    [win makeKeyAndOrderFront:nil];
  }
  [NSApp unhide:nil];
  [NSApp activateIgnoringOtherApps:YES];
}

- (void)hideMainWindow:(id)sender {
  (void)sender;
  self.userHidWindow = YES;
  NSWindow* win = self.mainWindow;
  if (win && ([win styleMask] & NSWindowStyleMaskFullScreen) != 0) {
    [win toggleFullScreen:nil];
  }
  if (g_callbacks.onHideWindow) {
    g_callbacks.onHideWindow();
  } else if (win) {
    [win orderOut:nil];
  }
}

- (BOOL)applicationShouldHandleReopen:(NSApplication*)sender hasVisibleWindows:(BOOL)flag {
  (void)sender;
  (void)flag;
  [self showMainWindow:nil];
  return YES;
}

- (void)onAppDidBecomeActive:(NSNotification*)note {
  (void)note;
  NSWindow* win = self.mainWindow;
  if (win && (self.userHidWindow || [win isMiniaturized])) {
    [self showMainWindow:nil];
  }
}

- (void)toggleMainWindow:(id)sender {
  NSWindow* win = self.mainWindow;
  if (!win) return;
  if ([win isVisible] && ![win isMiniaturized]) {
    [self hideMainWindow:sender];
  } else {
    [self showMainWindow:sender];
  }
}

- (void)minimizeMainWindow:(id)sender {
  (void)sender;
  NSWindow* win = self.mainWindow;
  if (!win) return;
  [win miniaturize:nil];
}

- (void)handleReopenEvent:(NSAppleEventDescriptor*)event withReplyEvent:(NSAppleEventDescriptor*)replyEvent {
  (void)event;
  (void)replyEvent;
  [self showMainWindow:nil];
}

- (void)menuWillOpen:(NSMenu*)menu {
  (void)menu;
  NSWindow* win = self.mainWindow;
  BOOL visible = (win != nil) && [win isVisible] && ![win isMiniaturized];
  self.trayToggleWindowItem.title = visible ? @"Hide TuimSpeak" : @"Show TuimSpeak";
}

- (void)openConnect:(id)sender {
  (void)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onShortcut) g_callbacks.onShortcut("connect");
}

- (void)openBookmarks:(id)sender {
  (void)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onShortcut) g_callbacks.onShortcut("bookmarks");
}

- (void)openIdentities:(id)sender {
  (void)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onShortcut) g_callbacks.onShortcut("identities");
}

- (void)openSettings:(id)sender {
  (void)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onShortcut) g_callbacks.onShortcut("settings");
}

- (void)openHelp:(id)sender {
  (void)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onShortcut) g_callbacks.onShortcut("help");
}

- (void)toggleMic:(id)sender {
  (void)sender;
  if (g_callbacks.onToggleMic) g_callbacks.onToggleMic();
}

- (void)toggleSpeaker:(id)sender {
  (void)sender;
  if (g_callbacks.onToggleSpeaker) g_callbacks.onToggleSpeaker();
}

- (void)bookmarkCurrentServer:(id)sender {
  (void)sender;
  if (g_callbacks.onBookmarkCurrent) g_callbacks.onBookmarkCurrent();
}

- (void)connectBookmark:(id)sender {
  NSMenuItem* item = (NSMenuItem*)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onConnectBookmark) g_callbacks.onConnectBookmark((int)item.tag, true);
}

- (void)connectBookmarkNewTab:(id)sender {
  NSMenuItem* item = (NSMenuItem*)sender;
  [self showMainWindow:nil];
  if (g_callbacks.onConnectBookmark) g_callbacks.onConnectBookmark((int)item.tag, false);
}

- (void)quitApp:(id)sender {
  (void)sender;
  if (g_callbacks.onQuit) {
    g_callbacks.onQuit();
  } else {
    [NSApp terminate:nil];
  }
}

@end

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

void SetupMacAppIntegration(void* nsWindowHandle, MacAppCallbacks callbacks) {
  @autoreleasepool {
    g_callbacks = std::move(callbacks);
    if (!g_macController) {
      g_macController = [[TuimMacController alloc] init];
    }

    NSWindow* win = (__bridge NSWindow*)nsWindowHandle;
    g_macController.mainWindow = win;

    if (win) {
      [win setReleasedWhenClosed:NO];
      [win setStyleMask:([win styleMask] | NSWindowStyleMaskTitled | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable)];
      [win setCollectionBehavior:([win collectionBehavior] | NSWindowCollectionBehaviorFullScreenPrimary | NSWindowCollectionBehaviorManaged)];
      [win setMinSize:NSMakeSize(780, 520)];
      // Remember window size & position across launches natively via NSUserDefaults
      [win setFrameUsingName:@"TuimSpeakMainWindow"];
      [win setFrameAutosaveName:@"TuimSpeakMainWindow"];

      // Keep traffic lights fully active: yellow minimizes to Dock, red hides to background (keeps voice alive!)
      NSButton* minBtn = [win standardWindowButton:NSWindowMiniaturizeButton];
      if (minBtn) [minBtn setEnabled:YES];

      NSButton* closeBtn = [win standardWindowButton:NSWindowCloseButton];
      if (closeBtn) {
        [closeBtn setEnabled:YES];
        [closeBtn setTarget:g_macController];
        [closeBtn setAction:@selector(hideMainWindow:)];
      }
    }

    // 1. Native macOS Top-Left Main Menu Bar
    NSMenu* mainMenu = [[NSMenu alloc] initWithTitle:@"MainMenu"];

    // App Menu (TuimSpeak)
    NSMenuItem* appMenuItem = [[NSMenuItem alloc] initWithTitle:@"TuimSpeak" action:nil keyEquivalent:@""];
    NSMenu* appMenu = [[NSMenu alloc] initWithTitle:@"TuimSpeak"];
    [appMenu addItemWithTitle:@"About TuimSpeak" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem* prefsItem = [appMenu addItemWithTitle:@"Settings…" action:@selector(openSettings:) keyEquivalent:@","];
    [prefsItem setTarget:g_macController];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"Hide TuimSpeak" action:@selector(hide:) keyEquivalent:@"h"];
    NSMenuItem* hideOthers = [appMenu addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    [hideOthers setKeyEquivalentModifierMask:(NSEventModifierFlagCommand | NSEventModifierFlagOption)];
    [appMenu addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem* quitItem = [appMenu addItemWithTitle:@"Quit TuimSpeak" action:@selector(quitApp:) keyEquivalent:@"q"];
    [quitItem setTarget:g_macController];
    [appMenuItem setSubmenu:appMenu];
    [mainMenu addItem:appMenuItem];

    // Connections Menu (TeamSpeak 3 standard + macOS Close Window ⌘W)
    NSMenuItem* connMenuItem = [[NSMenuItem alloc] initWithTitle:@"Connections" action:nil keyEquivalent:@""];
    NSMenu* connMenu = [[NSMenu alloc] initWithTitle:@"Connections"];
    NSMenuItem* connectItem = [connMenu addItemWithTitle:@"Connect…" action:@selector(openConnect:) keyEquivalent:@"s"];
    [connectItem setTarget:g_macController];
    NSMenuItem* connectTabItem = [connMenu addItemWithTitle:@"Connect in New Tab…" action:@selector(openConnect:) keyEquivalent:@"n"];
    [connectTabItem setTarget:g_macController];
    [connMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem* closeWinItem = [connMenu addItemWithTitle:@"Close Window" action:@selector(hideMainWindow:) keyEquivalent:@"w"];
    [closeWinItem setTarget:g_macController];
    [connMenuItem setSubmenu:connMenu];
    [mainMenu addItem:connMenuItem];

    // Bookmarks Menu (populated dynamically with saved bookmarks)
    NSMenuItem* bmMenuItem = [[NSMenuItem alloc] initWithTitle:@"Bookmarks" action:nil keyEquivalent:@""];
    NSMenu* bmMenu = [[NSMenu alloc] initWithTitle:@"Bookmarks"];
    [bmMenu setAutoenablesItems:NO];
    NSMenuItem* manageBmItem = [bmMenu addItemWithTitle:@"Manage Bookmarks…" action:@selector(openBookmarks:) keyEquivalent:@"b"];
    [manageBmItem setTarget:g_macController];
    NSMenuItem* addBmItem = [bmMenu addItemWithTitle:@"Add to Bookmarks" action:@selector(bookmarkCurrentServer:) keyEquivalent:@"d"];
    [addBmItem setTarget:g_macController];
    [addBmItem setEnabled:NO];
    g_macController.menuBookmarkCurrentItem = addBmItem;
    g_macController.bookmarksMenu = bmMenu;
    [bmMenuItem setSubmenu:bmMenu];
    [mainMenu addItem:bmMenuItem];

    // Self Menu (TeamSpeak 3 standard)
    NSMenuItem* selfMenuItem = [[NSMenuItem alloc] initWithTitle:@"Self" action:nil keyEquivalent:@""];
    NSMenu* selfMenu = [[NSMenu alloc] initWithTitle:@"Self"];
    NSMenuItem* idItem = [selfMenu addItemWithTitle:@"Identities…" action:@selector(openIdentities:) keyEquivalent:@"i"];
    [idItem setTarget:g_macController];
    [selfMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem* micItem = [selfMenu addItemWithTitle:@"Mute Microphone" action:@selector(toggleMic:) keyEquivalent:@"x"];
    [micItem setKeyEquivalentModifierMask:NSEventModifierFlagControl];
    [micItem setTarget:g_macController];
    g_macController.menuMicItem = micItem;
    NSMenuItem* spkItem = [selfMenu addItemWithTitle:@"Mute Speakers" action:@selector(toggleSpeaker:) keyEquivalent:@"d"];
    [spkItem setKeyEquivalentModifierMask:NSEventModifierFlagControl];
    [spkItem setTarget:g_macController];
    g_macController.menuSpkItem = spkItem;
    [selfMenuItem setSubmenu:selfMenu];
    [mainMenu addItem:selfMenuItem];

    // Edit Menu (native macOS text editing shortcuts)
    NSMenuItem* editMenuItem = [[NSMenuItem alloc] initWithTitle:@"Edit" action:nil keyEquivalent:@""];
    NSMenu* editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem* redoItem = [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [redoItem setKeyEquivalentModifierMask:(NSEventModifierFlagCommand | NSEventModifierFlagShift)];
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];
    [mainMenu addItem:editMenuItem];

    // Window Menu (100% standard macOS Window menu; macOS auto-inserts Fill/Center/Tile/window list)
    NSMenuItem* winMenuItem = [[NSMenuItem alloc] initWithTitle:@"Window" action:nil keyEquivalent:@""];
    NSMenu* winMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    [winMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [winMenu addItem:[NSMenuItem separatorItem]];
    [winMenu addItemWithTitle:@"Bring All to Front" action:@selector(arrangeInFront:) keyEquivalent:@""];
    [winMenuItem setSubmenu:winMenu];
    [mainMenu addItem:winMenuItem];

    // Help Menu
    NSMenuItem* helpMenuItem = [[NSMenuItem alloc] initWithTitle:@"Help" action:nil keyEquivalent:@""];
    NSMenu* helpMenu = [[NSMenu alloc] initWithTitle:@"Help"];
    NSMenuItem* shortcutsItem = [helpMenu addItemWithTitle:@"Keyboard Shortcuts & Help" action:@selector(openHelp:) keyEquivalent:@"?"];
    [shortcutsItem setTarget:g_macController];
    [helpMenuItem setSubmenu:helpMenu];
    [mainMenu addItem:helpMenuItem];

    [NSApp setMainMenu:mainMenu];
    [NSApp setWindowsMenu:winMenu];
    [NSApp setHelpMenu:helpMenu];

    // 2. macOS Top-Right Status Bar Tray Icon (NSStatusItem)
    if (!g_macController.statusItem) {
      NSStatusItem* item = [[NSStatusBar systemStatusBar] statusItemWithLength:NSSquareStatusItemLength];
      if (item.button) {
        item.button.image = CreateTrayTemplateImage();
        item.button.toolTip = @"TuimSpeak";
      }
      NSMenu* trayMenu = [[NSMenu alloc] initWithTitle:@"TuimSpeak"];
      trayMenu.delegate = g_macController;

      NSMenuItem* statusLine = [[NSMenuItem alloc] initWithTitle:@"TuimSpeak · Not Connected" action:nil keyEquivalent:@""];
      [statusLine setEnabled:NO];
      [trayMenu addItem:statusLine];
      g_macController.trayStatusItem = statusLine;

      NSMenuItem* toggleWin = [[NSMenuItem alloc] initWithTitle:@"Show TuimSpeak" action:@selector(toggleMainWindow:) keyEquivalent:@""];
      [toggleWin setTarget:g_macController];
      [trayMenu addItem:toggleWin];
      g_macController.trayToggleWindowItem = toggleWin;

      [trayMenu addItem:[NSMenuItem separatorItem]];

      NSMenuItem* trayMic = [[NSMenuItem alloc] initWithTitle:@"Mute Microphone" action:@selector(toggleMic:) keyEquivalent:@""];
      [trayMic setTarget:g_macController];
      [trayMenu addItem:trayMic];
      g_macController.trayMicItem = trayMic;

      NSMenuItem* traySpk = [[NSMenuItem alloc] initWithTitle:@"Mute Speakers" action:@selector(toggleSpeaker:) keyEquivalent:@""];
      [traySpk setTarget:g_macController];
      [trayMenu addItem:traySpk];
      g_macController.traySpkItem = traySpk;

      [trayMenu addItem:[NSMenuItem separatorItem]];

      NSMenuItem* trayConnect = [[NSMenuItem alloc] initWithTitle:@"Connect…" action:@selector(openConnect:) keyEquivalent:@""];
      [trayConnect setTarget:g_macController];
      [trayMenu addItem:trayConnect];

      NSMenuItem* trayPrefs = [[NSMenuItem alloc] initWithTitle:@"Settings…" action:@selector(openSettings:) keyEquivalent:@""];
      [trayPrefs setTarget:g_macController];
      [trayMenu addItem:trayPrefs];

      [trayMenu addItem:[NSMenuItem separatorItem]];

      NSMenuItem* trayQuit = [[NSMenuItem alloc] initWithTitle:@"Quit TuimSpeak" action:@selector(quitApp:) keyEquivalent:@""];
      [trayQuit setTarget:g_macController];
      [trayMenu addItem:trayQuit];

      item.menu = trayMenu;
      g_macController.statusItem = item;
    }

    // 3. Dock Icon Click & Cmd+Tab Activation -> Restore window if minimized or hidden in background.
    // Hook both immediately and on next main-loop tick (after AppKit finishLaunching sets its delegate/AE handler).
    [[NSNotificationCenter defaultCenter] addObserver:g_macController
                                             selector:@selector(onAppDidBecomeActive:)
                                                 name:NSApplicationDidBecomeActiveNotification
                                               object:NSApp];
    InstallDockReopenHook();
    dispatch_async(dispatch_get_main_queue(), ^{
      if (!g_macController) return;
      InstallDockReopenHook();
      [[NSAppleEventManager sharedAppleEventManager] setEventHandler:g_macController
                                                         andSelector:@selector(handleReopenEvent:withReplyEvent:)
                                                       forEventClass:kCoreEventClass
                                                          andEventID:kAEReopenApplication];
    });

    // 4. Local mouse monitor catches clicks on native titlebar / app-region:drag areas so HTML popups always dismiss
    if (!g_macController.mouseMonitor) {
      g_macController.mouseMonitor = [NSEvent
          addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown
                                       handler:^NSEvent*(NSEvent* event) {
                                         NSWindow* mainWin = g_macController.mainWindow;
                                         if (mainWin && event.window == mainWin && g_callbacks.onWindowMouseDown) {
                                           NSPoint loc = [event locationInWindow];
                                           CGFloat h = [[mainWin contentView] bounds].size.height;
                                           g_callbacks.onWindowMouseDown(loc.x, h - loc.y);
                                         }
                                         return event;
                                       }];
    }
  }
}

void UpdateMacTrayState(bool micMuted, bool speakerMuted, bool connected) {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!g_macController) return;
    NSControlStateValue micState = micMuted ? NSControlStateValueOn : NSControlStateValueOff;
    NSControlStateValue spkState = speakerMuted ? NSControlStateValueOn : NSControlStateValueOff;
    g_macController.trayMicItem.state = micState;
    g_macController.traySpkItem.state = spkState;
    g_macController.menuMicItem.state = micState;
    g_macController.menuSpkItem.state = spkState;
    g_macController.menuBookmarkCurrentItem.enabled = connected ? YES : NO;
    g_macController.trayStatusItem.title = connected ? @"TuimSpeak · Connected" : @"TuimSpeak · Not Connected";
  });
}

void UpdateMacBookmarksFromJson(const std::string& jsonLine) {
  std::string copy = jsonLine;
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!g_macController || !g_macController.bookmarksMenu) return;
    NSData* data = [NSData dataWithBytes:copy.data() length:copy.size()];
    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![parsed isKindOfClass:[NSDictionary class]]) return;
    NSArray* list = [(NSDictionary*)parsed objectForKey:@"bookmarks"];
    if (![list isKindOfClass:[NSArray class]]) return;

    NSMenu* menu = g_macController.bookmarksMenu;
    // Keep the first two static items ("Manage Bookmarks…" and "Add to Bookmarks")
    while ([menu numberOfItems] > 2) {
      [menu removeItemAtIndex:[menu numberOfItems] - 1];
    }

    if ([list count] == 0) return;
    [menu addItem:[NSMenuItem separatorItem]];

    for (id entry in list) {
      if (![entry isKindOfClass:[NSDictionary class]]) continue;
      NSDictionary* dict = (NSDictionary*)entry;
      NSNumber* idxNum = dict[@"index"];
      NSString* name = dict[@"name"];
      NSString* address = dict[@"address"];
      if (![idxNum isKindOfClass:[NSNumber class]]) continue;
      NSString* title = ([name isKindOfClass:[NSString class]] && [name length] > 0)
                            ? name
                            : ([address isKindOfClass:[NSString class]] ? address : @"Server");

      NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:title
                                                    action:@selector(connectBookmark:)
                                             keyEquivalent:@""];
      [item setTarget:g_macController];
      [item setTag:[idxNum integerValue]];
      if ([address isKindOfClass:[NSString class]] && [address length] > 0) {
        [item setToolTip:address];
      }
      [menu addItem:item];

      // Holding Option (⌥) while clicking connects in a new tab (native macOS alternate item!)
      NSMenuItem* altItem = [[NSMenuItem alloc] initWithTitle:[NSString stringWithFormat:@"%@ (New Tab)", title]
                                                       action:@selector(connectBookmarkNewTab:)
                                                keyEquivalent:@""];
      [altItem setKeyEquivalentModifierMask:NSEventModifierFlagOption];
      [altItem setAlternate:YES];
      [altItem setTarget:g_macController];
      [altItem setTag:[idxNum integerValue]];
      [menu addItem:altItem];
    }
  });
}

void ShowMainWindow(void* nsWindowHandle) {
  @autoreleasepool {
    NSWindow* win = (__bridge NSWindow*)nsWindowHandle;
    if (!win) return;
    if ([win isMiniaturized]) [win deminiaturize:nil];
    [win makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
  }
}

void HideMainWindow(void* nsWindowHandle) {
  @autoreleasepool {
    NSWindow* win = (__bridge NSWindow*)nsWindowHandle;
    if (!win) return;
    if (([win styleMask] & NSWindowStyleMaskFullScreen) != 0) {
      [win toggleFullScreen:nil];
    }
    [win orderOut:nil];
  }
}

void MinimizeMainWindow(void* nsWindowHandle) {
  @autoreleasepool {
    NSWindow* win = (__bridge NSWindow*)nsWindowHandle;
    if (!win) return;
    [win miniaturize:nil];
  }
}

void TeardownMacAppIntegration() {
  @autoreleasepool {
    if (!g_macController) return;
    if (g_macController.mouseMonitor) {
      [NSEvent removeMonitor:g_macController.mouseMonitor];
      g_macController.mouseMonitor = nil;
    }
    [[NSNotificationCenter defaultCenter] removeObserver:g_macController];
    [[NSAppleEventManager sharedAppleEventManager] removeEventHandlerForEventClass:kCoreEventClass
                                                                        andEventID:kAEReopenApplication];
    if (g_macController.statusItem) {
      [[NSStatusBar systemStatusBar] removeStatusItem:g_macController.statusItem];
      g_macController.statusItem = nil;
    }
    g_macController = nil;
    g_callbacks = {};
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
