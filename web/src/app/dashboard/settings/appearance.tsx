"use client";
import { Select, useCompass } from "@johnlocke117/compass-ui";
export function Appearance() {
    const { mode, setMode } = useCompass();
    return (
        <section>
            <h2 className="font-editorial text-[28px]">Appearance</h2>
            <p>Use Light or Dark, or follow your device with System.</p>
            <div className="max-w-[380px]">
                <Select
                    label="Color mode"
                    value={mode}
                    onValueChange={(v) => {
                        if (v === "light" || v === "dark" || v === "system")
                            setMode(v);
                    }}
                    options={["Light", "Dark", "System"].map((label) => ({
                        label,
                        value: label.toLowerCase(),
                    }))}
                />
            </div>
        </section>
    );
}
