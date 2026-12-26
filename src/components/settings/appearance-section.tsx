import { useTheme } from "next-themes";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { usePerformancePrefs } from "@/lib/prefs";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";
import { useCanvasScroll } from "@/lib/canvas-scroll-pref";
import type { WheelMode } from "@/lib/wheel-gesture";
import { useAvatarPreference } from "@/lib/avatar-preference";
import { useCursorPreference } from "@/lib/cursor-preference";

export default function AppearanceSection() {
    const [canvasScroll, setCanvasScroll] = useCanvasScroll();
    const { theme = "system", setTheme } = useTheme();
    const [prefs, setPrefs] = usePerformancePrefs();
    const [cursors, setCursors] = useCursorPreference();
    const [avatars, setAvatars] = useAvatarPreference();

    return (
        <SettingsPage title="Appearance" description="Theme and motion. Stored on this device only.">
            <SettingsGroup title="App">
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
