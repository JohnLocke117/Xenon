import {
    Archive,
    ArchiveRestore,
    Pencil,
    Trash2,
    Ellipsis,
    FolderInput,
} from "lucide-react";
import { useRef, useState, useEffect } from "react";
import {
    Button,
    IconButton,
    Dialog,
    DropdownMenu,
    TextField,
} from "@johnlocke117/compass-ui";
import type { SavedChat } from "@/lib/chat-client";
import { cn } from "@/lib/utils";

export type ChatAction = "rename" | "archive" | "delete" | "move";
type DialogAction = Exclude<ChatAction, "archive" | "move">;

export function ChatRow({
    chat,
    selected,
    renameDisabled,
    mutationDisabled,
    onSelect,
    onAction,
}: {
    chat: SavedChat;
    selected: boolean;
    renameDisabled: boolean;
    mutationDisabled: boolean;
    onSelect: () => void;
    onAction: (action: ChatAction, opener: HTMLButtonElement) => void;
}) {
    return (
        <li
            className={cn(
                "group relative flex min-w-0 items-center rounded-control text-muted-foreground hover:bg-accent",
                selected &&
                    "bg-[var(--compass-color-accent-surface)] text-[var(--compass-color-accent-text-default)] before:absolute before:inset-y-0 before:start-0 before:w-0.5 before:bg-[var(--compass-color-accent-base)]"
            )}
        >
            <button
                type="button"
                className="h-8 min-w-0 flex-1 truncate px-3 text-start text-sm aria-current:font-semibold"
                aria-current={selected ? "true" : undefined}
                onClick={onSelect}
            >
                {chat.title}
            </button>
            <ChatMenu
                chat={chat}
                selected={selected}
                renameDisabled={renameDisabled}
                mutationDisabled={mutationDisabled}
                onAction={onAction}
            />
        </li>
    );
}
export function ChatActionDialog({
    opener,
    action,
    chat,
    busy,
    error,
    onConfirm,
    onClose,
}: {
    opener: HTMLButtonElement;
    action: DialogAction;
    chat: SavedChat;
    busy: boolean;
    error: string;
    onConfirm: (title: string) => void;
    onClose: () => void;
}) {
    useEffect(
        () => () => {
            queueMicrotask(() => {
                if (opener.isConnected) opener.focus();
            });
        },
        [opener]
    );
    const titleInput = useRef<HTMLInputElement>(null);
    const cancelButton = useRef<HTMLButtonElement>(null);
    const [title, setTitle] = useState(chat.title);
    const renaming = action === "rename";

    function dismiss() {
        if (!busy) onClose();
    }
    return (
        <Dialog.Root
            open
            onOpenChange={(v) => {
                if (!v) dismiss();
            }}
        >
            <Dialog.Content
                className="x-dialog chat-confirmation"
                dismissLabel="Close conversation dialog"
                heading={
                    renaming ? "Rename conversation" : "Delete conversation?"
                }
                initialFocusRef={renaming ? titleInput : cancelButton}
            >
                <form
                    className="flex flex-1 flex-col justify-between gap-6"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!busy && (!renaming || title.trim()))
                            onConfirm(title.trim());
                    }}
                >
                    {renaming ? (
                        <TextField
                            label="Conversation title"
                            onFocus={(event) => event.currentTarget.select()}
                            ref={titleInput}
                            value={title}
                            maxLength={255}
                            onChange={(event) => setTitle(event.target.value)}
                        />
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            “{chat.title}” and all its branches will be
                            permanently deleted.
                        </p>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-destructive">
                            {error}
                        </p>
                    )}
                    <div className="flex flex-wrap justify-end gap-2 border-t pt-6">
                        <Button
                            ref={cancelButton}
                            type="button"
                            appearance="secondary"
                            disabled={busy}
                            onClick={dismiss}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            intent={renaming ? "default" : "destructive"}
                            disabled={busy || (renaming && !title.trim())}
                        >
                            {renaming ? "Save title" : "Delete permanently"}
                        </Button>
                    </div>
                </form>
            </Dialog.Content>
        </Dialog.Root>
    );
}
export function ChatMenu({
    chat,
    renameDisabled,
    mutationDisabled,
    onAction,
    selected,
    header = false,
}: Omit<Parameters<typeof ChatRow>[0], "onSelect"> & { header?: boolean }) {
    const trigger = useRef<HTMLButtonElement>(null);
    function choose(action: ChatAction) {
        if (trigger.current) onAction(action, trigger.current);
    }
    return (
        <DropdownMenu
            menuLabel="Conversation actions"
            side={header ? "bottom" : "right"}
            align={header ? "end" : "start"}
            trigger={
                <IconButton
                    ref={trigger}
                    aria-label={
                        header
                            ? "Manage conversation"
                            : `Actions for ${chat.title}`
                    }
                    size="sm"
                    appearance="quiet"
                    icon={<Ellipsis />}
                    className={cn(
                        !selected &&
                            "md:pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
                    )}
                />
            }
            commands={[
                {
                    id: "rename",
                    label: "Rename",
                    icon: <Pencil />,
                    disabled: renameDisabled,
                    onSelect: () => choose("rename"),
                },
                {
                    id: "move",
                    label: "Move to project",
                    icon: <FolderInput />,
                    disabled: renameDisabled,
                    onSelect: () => choose("move"),
                },
                {
                    id: "archive",
                    label: chat.archived_at ? "Restore" : "Archive",
                    icon: chat.archived_at ? <ArchiveRestore /> : <Archive />,
                    disabled: mutationDisabled,
                    onSelect: () => choose("archive"),
                },
                {
                    id: "delete",
                    label: "Delete",
                    intent: "destructive",
                    separatorBefore: true,
                    icon: <Trash2 />,
                    disabled: mutationDisabled,
                    onSelect: () => choose("delete"),
                },
            ]}
        />
    );
}
