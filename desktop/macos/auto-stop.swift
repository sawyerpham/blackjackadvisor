import Carbon
import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
var key: EventHotKeyRef?
let id = EventHotKeyID(signature: 0x424A4144, id: 1)
let target = GetApplicationEventTarget()
guard InstallEventHandler(target, { _, _, _ in
    print("STOP")
    fflush(stdout)
    return noErr
}, 1, &event, nil, nil) == noErr,
RegisterEventHotKey(UInt32(kVK_ANSI_X), UInt32(controlKey | optionKey | cmdKey), id, target, 0, &key) == noErr
else { exit(1) }
print("READY")
fflush(stdout)
FileHandle.standardInput.readabilityHandler = { handle in
    if handle.availableData.isEmpty { exit(0) }
}
app.run()
