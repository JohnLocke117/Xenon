"use client";

import { Button, TextArea } from "@johnlocke117/compass-ui";
import { useState, type FormEvent } from "react";

const MAX_INSTRUCTION_CHARS = 4000;

export function CustomInstructions({ initialValue }: { initialValue: string }) {
    const [value, setValue] = useState(initialValue);
    const [saved, setSaved] = useState(initialValue);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setSaving(true);
        setError("");
        setNotice("");
        try {
            const response = await fetch("/api/llm/instructions", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ instructions: value }),
            });
            if (!response.ok) {
                setError(
                    response.status === 401 || response.status === 403
                        ? "Sign in again to save your instructions."
                        : "Custom instructions could not be saved."
                );
                return;
            }
            const result: { instructions: string | null } =
                await response.json();
            const instructions = result.instructions ?? "";
            setSaved(instructions);
            setValue(instructions);
            setNotice(
                instructions ? "Instructions saved." : "Instructions cleared."
            );
        } catch {
            setError("Custom instructions could not be saved.");
        } finally {
            setSaving(false);
        }
    }

    return (
        <form className="max-w-xl space-y-4" onSubmit={save}>
            <TextArea
                label="Instructions"
                name="instructions"
                rows={5}
                maxLength={MAX_INSTRUCTION_CHARS}
                value={value}
                disabled={saving}
                onChange={(event) => {
                    setValue(event.target.value);
                    setNotice("");
                    setError("");
                }}
            />
            <Button type="submit" disabled={saving || value.trim() === saved}>
                {saving ? "Saving…" : "Save instructions"}
            </Button>
            {error && <p role="alert">{error}</p>}
            {notice && <p role="status">{notice}</p>}
        </form>
    );
}
