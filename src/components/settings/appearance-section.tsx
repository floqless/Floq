import { useTheme } from "next-themes";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { usePerformancePrefs } from "@/lib/prefs";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";
import { useCanvasScroll } from "@/lib/canvas-scroll-pref";
import type { WheelMode } from "@/lib/wheel-gesture";
import { useAvatarPreference } from "@/lib/avatar-preference";
import { useCursorPreference } from "@/lib/cursor-preference";
import { useMaterialPreference, type MaterialPreference } from "@/lib/material-preference";
import { useNativeMaterialSupport } from "@/lib/native-material";

export default function AppearanceSection() {
    const [canvasScroll, setCanvasScroll] = useCanvasScroll();
    const { theme = "system", setTheme } = useTheme();
    const [prefs, setPrefs] = usePerformancePrefs();
    const [material, setMaterial] = useMaterialPreference();
    const [cursors, setCursors] = useCursorPreference();
    const [avatars, setAvatars] = useAvatarPreference();
    const support = useNativeMaterialSupport() ?? [];
    // macOS has one translucent material (vibrancy), stored as "mica". Windows lists what the build supports.
    const materialOptions: { value: MaterialPreference; label: string }[] = support.includes("vibrancy")
        ? [{ value: "mica", label: "Vibrancy" }]
        : [
            ...(support.includes("mica") ? [{ value: "mica" as const, label: "Mica" }] : []),
            ...(support.includes("acrylic") ? [{ value: "acrylic" as const, label: "Acrylic" }] : []),
        ];
    materialOptions.push({ value: "solid", label: "Solid" });
    // An unsupported stored value (e.g. Mica after moving to Windows 10) renders as Solid, which is what applies.
    const materialValue = support.includes("vibrancy") && material === "acrylic"
        ? "mica"
        : materialOptions.some((option) => option.value === material) ? material : "solid";
    const acrylicOnly = support.includes("acrylic") && !support.includes("mica");
    const materialDescription = support.length === 0
        ? "Translucent window materials need Windows 10 or later, or macOS. This window is solid."
        : `${support.includes("vibrancy") ? "Vibrancy lets" : acrylicOnly ? "Acrylic lets" : "Mica and Acrylic let"} the desktop show through the window shell. The window turns solid when transparency effects are off in your OS settings${support.includes("acrylic") ? ", and with Acrylic while Floq is in the background" : ""}.${acrylicOnly ? " Acrylic may lag while moving or resizing the window." : ""}`;

    return (
        <SettingsPage title="Appearance" description="Theme, window and motion. Stored on this device only.">
            <SettingsGroup title="App">
                <SettingRow settingId="appearance-material" label="Material" htmlFor="appearance-material" description={materialDescription}>
                    <Select value={materialValue} onValueChange={(value) => setMaterial(value as MaterialPreference)} disabled={support.length === 0}>
                        <SelectTrigger id="appearance-material" className="w-36"><SelectValue /></SelectTrigger>
                        <SelectContent>{materialOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                    </Select>
                </SettingRow>
                <SettingRow settingId="appearance-theme" label="Theme" htmlFor="appearance-theme" description="Follow the system or force light or dark.">
                    <Select value={theme} onValueChange={setTheme}>
                        <SelectTrigger id="appearance-theme" className="w-36">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="system">System</SelectItem>
                            <SelectItem value="light">Light</SelectItem>
                            <SelectItem value="dark">Dark</SelectItem>
                        </SelectContent>
                    </Select>
                </SettingRow>
                <SettingRow settingId="appearance-cursors" label="Custom cursors" htmlFor="appearance-custom-cursors" description="Floq’s own pointer set inside this window only. Turn off to use your system cursors. Terminals always keep the native cursor.">
                    <Switch id="appearance-custom-cursors" checked={cursors === "custom"} onCheckedChange={(v) => setCursors(v ? "custom" : "system")} />
                </SettingRow>
                <SettingRow settingId="appearance-robot-avatars" label="Robot avatars" htmlFor="appearance-robot-avatars" description="Give each agent its own generated Floq avatar, with the provider logo as a small corner badge. Turn off to show the provider logo alone.">
                    <Switch id="appearance-robot-avatars" checked={avatars === "on"} onCheckedChange={(v) => setAvatars(v ? "on" : "off")} />
                </SettingRow>
            </SettingsGroup>

            <SettingsGroup title="Canvas">
                <SettingRow settingId="appearance-canvas-scroll" label="Canvas scroll" htmlFor="appearance-canvas-scroll" description="Auto tells a touchpad from a mouse wheel: two-finger scroll pans, pinch and Ctrl+wheel zoom. Applies to the agent canvas and the memory graph.">
                    <Select value={canvasScroll} onValueChange={(value) => setCanvasScroll(value as WheelMode)}>
                        <SelectTrigger id="appearance-canvas-scroll" className="w-56"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="auto">Auto (recommended)</SelectItem>
                            <SelectItem value="trackpad">Trackpad: scroll pans</SelectItem>
                            <SelectItem value="mouse">Mouse: scroll zooms</SelectItem>
                        </SelectContent>
                    </Select>
                </SettingRow>
            </SettingsGroup>

            <SettingsGroup title="Motion">
                <SettingRow settingId="performance-reduce-motion"
                    label="Reduce interface motion"
                    htmlFor="performance-reduce-motion"
                    description="Reduces interface transitions and animations. Terminal cursor blink is set under Terminal."
                >
                    <Switch
                        id="performance-reduce-motion"
                        checked={prefs.reduceMotion}
                        onCheckedChange={(reduceMotion) => setPrefs({ reduceMotion })}
                    />
                </SettingRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
