import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { effectiveScrollback, usePerformancePrefs, useTerminalPrefs, type CursorStyle } from "@/lib/prefs";
import { SettingRow, SettingsGroup, SettingsPage } from "./ui";

export default function TerminalSection() {
    const [terminal, setTerminal] = useTerminalPrefs();
    const [prefs, setPrefs] = usePerformancePrefs();
    const currentLimit = effectiveScrollback(prefs);

    function setMode(value: string) {
        if (value === "automatic" || value === "balanced" || value === "low-memory" || value === "custom") {
            setPrefs({ mode: value });
        }
    }

    return (
        <SettingsPage title="Terminal" description="Text and history of every terminal. Stored on this device only.">
            <SettingsGroup title="Text">
                <SettingRow settingId="appearance-font-size" label="Font size" description="Applies to open terminals immediately.">
                    <span className="w-10 text-right text-sm tabular-nums text-muted-foreground">{terminal.fontSize}px</span>
                    <Slider
                        aria-label="Terminal font size"
                        className="w-40"
                        min={11}
                        max={18}
                        step={1}
                        value={[terminal.fontSize]}
                        onValueChange={([v]) => setTerminal({ fontSize: v })}
                    />
                </SettingRow>
                <SettingRow settingId="appearance-cursor-style" label="Cursor style" htmlFor="appearance-cursor">
                    <Select value={terminal.cursorStyle} onValueChange={(v) => setTerminal({ cursorStyle: v as CursorStyle })}>
                        <SelectTrigger id="appearance-cursor" className="w-36">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="block">Block</SelectItem>
                            <SelectItem value="bar">Bar</SelectItem>
                            <SelectItem value="underline">Underline</SelectItem>
                        </SelectContent>
                    </Select>
                </SettingRow>
                <SettingRow settingId="appearance-cursor-blink" label="Cursor blink" htmlFor="appearance-cursor-blink">
                    <Switch id="appearance-cursor-blink" checked={terminal.cursorBlink} onCheckedChange={(v) => setTerminal({ cursorBlink: v })} />
                </SettingRow>
                <SettingRow settingId="performance-smooth-scroll"
                    label="Smooth terminal scrolling"
                    htmlFor="performance-smooth-terminal-scroll"
                    description="Adds a brief animation as new terminal output scrolls into view."
                >
                    <Switch
                        id="performance-smooth-terminal-scroll"
                        checked={prefs.smoothTerminalScrolling}
                        onCheckedChange={(smoothTerminalScrolling) => setPrefs({ smoothTerminalScrolling })}
                    />
                </SettingRow>
            </SettingsGroup>

            <SettingsGroup title="History and memory">
                <div className="divide-y divide-border">
                    <SettingRow settingId="performance-history"
                        label="History profile"
                        description={`${prefs.mode === "automatic" ? "Currently keeps" : "Keeps"} ${currentLimit.toLocaleString()} lines per terminal.`}
                    >
                        <Select value={prefs.mode} onValueChange={setMode}>
                            <SelectTrigger className="w-40" aria-label="Terminal history profile">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="automatic">Automatic</SelectItem>
                                <SelectItem value="balanced">Balanced</SelectItem>
                                <SelectItem value="low-memory">Low memory</SelectItem>
                                <SelectItem value="custom">Custom</SelectItem>
                            </SelectContent>
                        </Select>
                    </SettingRow>
                    {prefs.mode === "custom" && (
                        <SettingRow settingId="performance-scrollback" label="Scrollback lines" description="Older output is removed as new lines arrive.">
                            <span className="w-16 text-right text-sm tabular-nums text-muted-foreground">{prefs.scrollback.toLocaleString()}</span>
                            <Slider
                                className="w-40"
                                min={1_000}
                                max={20_000}
                                step={1_000}
                                value={[prefs.scrollback]}
                                aria-label="Terminal scrollback lines"
                                onValueChange={([value]) => setPrefs({ mode: "custom", scrollback: value })}
                            />
                        </SettingRow>
                    )}
                    <SettingRow settingId="performance-background-terminals" label="Background terminals" description="Hidden tabs of the current project kept loaded. Others reload when you open them; 0 uses the least memory.">
                        <span className="w-16 text-right text-sm tabular-nums text-muted-foreground">{prefs.warmTerminals}</span>
                        <Slider
                            className="w-40"
                            min={0}
                            max={6}
                            step={1}
                            value={[prefs.warmTerminals]}
                            aria-label="Background terminals kept loaded"
                            onValueChange={([value]) => setPrefs({ warmTerminals: value })}
                        />
                    </SettingRow>
                    <p className="px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                        Lower limits use less memory and keep less output available to review or search. Reducing the limit immediately removes the oldest terminal lines.
                    </p>
                </div>
            </SettingsGroup>
        </SettingsPage>
    );
}
