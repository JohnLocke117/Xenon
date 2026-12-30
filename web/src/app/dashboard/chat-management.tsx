import {
    Archive,
    ArchiveRestore,
    Pencil,
    Trash2,
    Ellipsis,
} from "lucide-react";
import { useRef, useState } from "react";
import {
    Button,
    IconButton,
    Dialog,
    DropdownMenu,
    TextField,
} from "@johnlocke117/compass-ui";
import type { SavedChat } from "@/lib/chat-client";
import { cn } from "@/lib/utils";

export type ChatAction = "rename" | "archive" | "delete";
type DialogAction = Exclude<ChatAction, "archive">;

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
    onAction: (action: ChatAction) => void;
}) {
    return (
        <li
            className={cn(
                "group flex min-w-0 items-center rounded-control hover:bg-accent",
                selected && "bg-[var(--compass-color-accent-surface)]"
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
            <DropdownMenu
                menuLabel="Conversation actions"
                side="right"
                align="start"
                trigger={
                    <IconButton
                        aria-label={`Actions for ${chat.title}`}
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
                        onSelect: () => onAction("rename"),
                    },
                    {
                        id: "archive",
                        label: chat.archived_at ? "Restore" : "Archive",
                        icon: chat.archived_at ? (
                            <ArchiveRestore />
                        ) : (
                            <Archive />
                        ),
                        disabled: mutationDisabled,
                        onSelect: () => onAction("archive"),
                    },
                    {
                        id: "delete",
                        label: "Delete",
                        intent: "destructive",
                        separatorBefore: true,
                        icon: <Trash2 />,
                        disabled: mutationDisabled,
                        onSelect: () => onAction("delete"),
                    },
                ]}
            />
        </li>
    );
}
export function ChatActionDialog({
    action,
    chat,
    busy,
    error,
    onConfirm,
    onClose,
}: {
    action: DialogAction;
    chat: SavedChat;
    busy: boolean;
    error: string;
    onConfirm: (title: string) => void;
    onClose: () => void;
}) {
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
                confirmation
                heading={
                    renaming ? "Rename conversation" : "Delete conversation?"
                }
                initialFocusRef={renaming ? titleInput : cancelButton}
            >
                <form
                    className="space-y-4 p-4 sm:p-5"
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
                            Permanently delete “{chat.title}”?
                        </p>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-destructive">
                            {error}
                        </p>
                    )}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            ref={cancelButton}
                            type="button"
                            appearance="quiet"
                            size="sm"
                            disabled={busy}
                            onClick={dismiss}
                        >
                            {renaming ? "Cancel" : "Keep chat"}
                        </Button>
                        <Button
                            type="submit"
                            intent={renaming ? "default" : "destructive"}
                            size="sm"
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
