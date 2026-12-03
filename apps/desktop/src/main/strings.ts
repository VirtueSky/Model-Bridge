// Main-process strings (tray, dialogs, notifications) in Vietnamese and English.
import type { Prefs } from '../shared/ipc.js';
import type { ServerState } from './supervisor.js';

const vi = {
  state: {
    running: 'Đang chạy',
    stopped: 'Đã dừng',
    starting: 'Đang khởi động',
    stopping: 'Đang dừng',
    error: 'Lỗi',
  } as Record<ServerState, string>,
  trayTooltip: (s: string) => `ModelBridge — ${s}`,
  open: 'Mở ModelBridge',
  start: 'Bật server',
  stop: 'Dừng server',
  copyEndpoint: 'Sao chép endpoint',
  quit: 'Thoát hẳn',
  serverLine: (s: string, owner: string) => `Server: ${s}${owner}`,
  fromTerminal: ' (từ terminal)',
  firstCloseTitle: 'ModelBridge vẫn đang chạy',
  firstCloseBody:
    'Server vẫn phục vụ Claude Code/Codex. Mở lại từ biểu tượng ở khay hệ thống; chọn "Thoát hẳn" trong menu biểu tượng để tắt.',
  externalQuitTitle: 'Server đang chạy từ terminal',
  externalQuitMessage: 'Dừng server hay để server tiếp tục chạy?',
  externalQuitDetail: 'Server này được khởi động bên ngoài app (ví dụ bằng `modelbridge start`).',
  stopServer: 'Dừng server',
  keepRunning: 'Để server tiếp tục chạy',
  cancel: 'Hủy',
};

const en: typeof vi = {
  state: {
    running: 'Running',
    stopped: 'Stopped',
    starting: 'Starting',
    stopping: 'Stopping',
    error: 'Error',
  },
  trayTooltip: (s) => `ModelBridge — ${s}`,
  open: 'Open ModelBridge',
  start: 'Start server',
  stop: 'Stop server',
  copyEndpoint: 'Copy endpoint',
  quit: 'Quit',
  serverLine: (s, owner) => `Server: ${s}${owner}`,
  fromTerminal: ' (from terminal)',
  firstCloseTitle: 'ModelBridge is still running',
  firstCloseBody:
    'The server keeps serving Claude Code/Codex. Reopen it from the tray icon; choose "Quit" in the tray menu to exit completely.',
  externalQuitTitle: 'Server started from a terminal',
  externalQuitMessage: 'Stop the server or keep it running?',
  externalQuitDetail: 'This server was started outside the app (for example with `modelbridge start`).',
  stopServer: 'Stop server',
  keepRunning: 'Keep it running',
  cancel: 'Cancel',
};

export type Strings = typeof vi;
export const strings = (lang: Prefs['language']): Strings => (lang === 'en' ? en : vi);
