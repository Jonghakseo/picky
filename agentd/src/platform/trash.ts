/**
 * Moving a file or folder to the Trash (macOS) or the Recycle Bin (Windows), with programs the system has. It rejects when the item was not
 * moved, and never deletes instead: on Windows a drive without a Recycle Bin (a network share, or one whose Bin is off) is refused.
 */
import { copyEnvironment, setEnvironmentValue } from "./env.js";
import { execFile, windowsSystemProgram } from "./spawn.js";

export interface TrashCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface TrashOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  run?: (command: TrashCommand) => Promise<void>;
}

const TIMEOUT_MS = 60_000;
/** The path travels in the environment, so it needs no quoting. */
const PATH_VARIABLE = "PICKY_TRASH_PATH";

/** The call the Mac app makes (`FileManager.trashItem`). It needs no permission to control Finder. */
const MAC_SCRIPT = [
  "ObjC.import('Foundation');",
  `const file = $.NSProcessInfo.processInfo.environment.objectForKey('${PATH_VARIABLE}');`,
  "const error = $();",
  "if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(file), null, error)) throw new Error(ObjC.unwrap(error.localizedDescription));",
].join("\n");

/**
 * The shell's own delete (`IFileOperation`). Windows says before each item whether it goes to the Recycle Bin (`TSF_DELETE_RECYCLE_IF_POSSIBLE`
 * in `PreDeleteItem`); an item that would be deleted for good is cancelled there, as Chromium does. The interfaces list every method up to the
 * last one used, because a COM call goes by position.
 */
const WINDOWS_SOURCE = `
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItem { }

[ComVisible(true), Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperationProgressSink {
  [PreserveSig] int StartOperations();
  [PreserveSig] int FinishOperations(int result);
  [PreserveSig] int PreRenameItem(uint flags, IntPtr item, IntPtr name);
  [PreserveSig] int PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr created);
  [PreserveSig] int PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
  [PreserveSig] int PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr created);
  [PreserveSig] int PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
  [PreserveSig] int PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr created);
  [PreserveSig] int PreDeleteItem(uint flags, IntPtr item);
  [PreserveSig] int PostDeleteItem(uint flags, IntPtr item, int result, IntPtr created);
  [PreserveSig] int PreNewItem(uint flags, IntPtr folder, IntPtr name);
  [PreserveSig] int PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attributes, int result, IntPtr created);
  [PreserveSig] int UpdateProgress(uint total, uint done);
  [PreserveSig] int ResetTimer();
  [PreserveSig] int PauseTimer();
  [PreserveSig] int ResumeTimer();
}

[ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperation {
  void Advise(IntPtr sink, out uint cookie);
  void Unadvise(uint cookie);
  void SetOperationFlags(uint flags);
  void SetProgressMessage(IntPtr message);
  void SetProgressDialog(IntPtr dialog);
  void SetProperties(IntPtr properties);
  void SetOwnerWindow(IntPtr window);
  void ApplyPropertiesToItem(IntPtr item);
  void ApplyPropertiesToItems(IntPtr items);
  void RenameItem(IntPtr item, IntPtr name, IntPtr sink);
  void RenameItems(IntPtr items, IntPtr name);
  void MoveItem(IntPtr item, IntPtr folder, IntPtr name, IntPtr sink);
  void MoveItems(IntPtr items, IntPtr folder);
  void CopyItem(IntPtr item, IntPtr folder, IntPtr name, IntPtr sink);
  void CopyItems(IntPtr items, IntPtr folder);
  void DeleteItem(IShellItem item, IFileOperationProgressSink sink);
  void DeleteItems(IntPtr items);
  void NewItem(IntPtr folder, uint attributes, IntPtr name, IntPtr template, IntPtr sink);
  void PerformOperations();
  void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public class RecycleOnly : IFileOperationProgressSink {
  public bool Refused;
  public int Result = unchecked((int)0x80004005);
  public int StartOperations() { return 0; }
  public int FinishOperations(int result) { return 0; }
  public int PreRenameItem(uint flags, IntPtr item, IntPtr name) { return 0; }
  public int PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr created) { return 0; }
  public int PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name) { return 0; }
  public int PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr created) { return 0; }
  public int PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name) { return 0; }
  public int PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr created) { return 0; }
  public int PreDeleteItem(uint flags, IntPtr item) {
    if ((flags & 0x80) != 0) return 0;
    Refused = true;
    return unchecked((int)0x80004004);
  }
  public int PostDeleteItem(uint flags, IntPtr item, int result, IntPtr created) { Result = result; return 0; }
  public int PreNewItem(uint flags, IntPtr folder, IntPtr name) { return 0; }
  public int PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attributes, int result, IntPtr created) { return 0; }
  public int UpdateProgress(uint total, uint done) { return 0; }
  public int ResetTimer() { return 0; }
  public int PauseTimer() { return 0; }
  public int ResumeTimer() { return 0; }
}

public static class PickyTrash {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, [In] ref Guid type, out IShellItem item);

  public static void Move(string path) {
    Guid type = typeof(IShellItem).GUID;
    IShellItem item;
    SHCreateItemFromParsingName(path, IntPtr.Zero, ref type, out item);
    IFileOperation operation = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09")));
    // No windows of its own (FOF_NO_UI), undoable, to the Recycle Bin, and stop at the first failure.
    operation.SetOperationFlags(0x0614 | 0x0040 | 0x00080000 | 0x00100000);
    RecycleOnly sink = new RecycleOnly();
    operation.DeleteItem(item, sink);
    Exception failure = null;
    try { operation.PerformOperations(); } catch (Exception error) { failure = error; }
    if (sink.Refused) throw new InvalidOperationException("This drive has no Recycle Bin.");
    if (failure != null) throw failure;
    bool aborted;
    operation.GetAnyOperationsAborted(out aborted);
    if (aborted) throw new InvalidOperationException("Windows did not move the item to the Recycle Bin.");
    if (sink.Result < 0) Marshal.ThrowExceptionForHR(sink.Result);
  }
}
`;

/** Printed as base64 of UTF-8, because the console writes in the system's code page. */
const WINDOWS_SCRIPT = `$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
${WINDOWS_SOURCE}
'@
  [PickyTrash]::Move($env:${PATH_VARIABLE})
} catch {
  $failure = $_.Exception
  while ($failure.InnerException) { $failure = $failure.InnerException }
  [Console]::Error.Write('failure ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($failure.Message)))
  exit 1
}
`;

export function trashCommand(file: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): TrashCommand {
  if (platform === "darwin") return { command: "/usr/bin/osascript", args: ["-l", "JavaScript", "-e", MAC_SCRIPT], env: { ...env, [PATH_VARIABLE]: file } };
  if (platform !== "win32") throw new Error("Picky cannot move files to the trash on this system.");
  const childEnv = copyEnvironment(env, "win32");
  // Set by PowerShell 7 for its children, it makes Windows PowerShell load modules it cannot run.
  setEnvironmentValue(childEnv, "PSModulePath", undefined, "win32");
  setEnvironmentValue(childEnv, PATH_VARIABLE, file, "win32");
  return {
    command: windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe", env),
    // The shell's COM objects want a single-threaded apartment. Encoded, so that no quote has to survive the command line.
    args: ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64")],
    env: childEnv,
  };
}

/** `file` is a full path that the caller has checked. */
export async function moveToTrash(file: string, { platform = process.platform, env = process.env, run = runCommand }: TrashOptions = {}): Promise<void> {
  try {
    await run(trashCommand(file, platform, env));
  } catch (error) {
    const written = (error as { stderr?: string }).stderr?.trim();
    if (!written) throw error;
    const encoded = /failure ([A-Za-z0-9+/=]+)/.exec(written)?.[1];
    throw new Error(encoded === undefined ? written.slice(0, 500) : Buffer.from(encoded, "base64").toString("utf8"), { cause: error });
  }
}

function runCommand({ command, args, env }: TrashCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { env, encoding: "utf8", timeout: TIMEOUT_MS }, (error, _stdout, stderr) => {
      // Node's own message repeats the whole script.
      if (error) reject(Object.assign(new Error("The item could not be moved to the trash.", { cause: error }), { stderr }));
      else resolve();
    });
  });
}
