import { Ellipsis, MessageSquare } from "lucide-react";
import {
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
    const id = useId();
    const row = useRef<HTMLLIElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<CSSProperties | null>(null);

    useEffect(() => {
        if (!position) return;

        const firstAction = menu.current?.querySelector<HTMLButtonElement>(
            "button:not(:disabled)"
        );
        firstAction?.focus({ preventScroll: true });

        function close() {
            setPosition(null);
            if (menu.current?.contains(document.activeElement))
                trigger.current?.focus({ preventScroll: true });
        }

        function dismissOutside(event: PointerEvent) {
            if (
                event.target instanceof Node &&
                !row.current?.contains(event.target)
            )
                setPosition(null);
        }

        document.addEventListener("pointerdown", dismissOutside);
        window.addEventListener("scroll", close, true);
        window.addEventListener("resize", close);
        return () => {
            document.removeEventListener("pointerdown", dismissOutside);
            window.removeEventListener("scroll", close, true);
            window.removeEventListener("resize", close);
        };
    }, [position]);

    function toggle() {
        if (position) {
            setPosition(null);
            return;
        }

        const rect = trigger.current?.getBoundingClientRect();
        if (!rect) return;
        const below = window.innerHeight - rect.bottom >= 126 || rect.top < 126;
        setPosition({
            left: Math.max(8, rect.right - 160),
            ...(below
                ? { top: rect.bottom + 4 }
                : { bottom: window.innerHeight - rect.top + 4 }),
        });
    }

    function choose(action: ChatAction) {
        trigger.current?.focus({ preventScroll: true });
        setPosition(null);
        onAction(action);
    }

    return (
        <li
            ref={row}
            className={cn(
                "group flex min-w-0 items-center rounded-control transition-colors",
                selected ? "bg-card" : "hover:bg-accent"
            )}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                    setPosition(null);
            }}
            onKeyDown={(event) => {
                if (!position || event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                trigger.current?.focus({ preventScroll: true });
                setPosition(null);
            }}
        >
            <Button
                type="button"
                variant="ghost"
                className={cn(
                    "h-9 min-w-0 flex-1 justify-start pe-1 ps-3 hover:bg-transparent",
                    selected && "font-semibold"
                )}
                aria-current={selected ? "true" : undefined}
                onClick={onSelect}
            >
                <MessageSquare
                    size={15}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                />
                <span className="truncate">{chat.title}</span>
            </Button>
            <Button
                ref={trigger}
                type="button"
                variant="selection"
                size="icon"
                className={cn(
                    "me-1 size-8 transition-[background-color,opacity]",
                    !position &&
                        "md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                )}
                aria-label={`Actions for ${chat.title}`}
                aria-expanded={!!position}
                aria-controls={position ? id : undefined}
                onClick={toggle}
            >
                <Ellipsis size={17} aria-hidden="true" />
            </Button>
            {position && (
                <div
                    ref={menu}
                    id={id}
                    role="group"
                    aria-label="Conversation actions"
                    style={position}
                    className="fixed z-30 grid w-40 rounded-surface border bg-card p-1 shadow-md"
                >
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="justify-start"
                        disabled={renameDisabled}
                        onClick={() => choose("rename")}
                    >
                        Rename
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="justify-start"
                        disabled={mutationDisabled}
                        onClick={() => choose("archive")}
                    >
                        {chat.archived_at ? "Restore" : "Archive"}
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="justify-start text-destructive hover:bg-destructive/10"
                        disabled={mutationDisabled}
                        onClick={() => choose("delete")}
                    >
                        Delete
                    </Button>
                </div>
            )}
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
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const titleInput = useRef<HTMLInputElement>(null);
    const cancelButton = useRef<HTMLButtonElement>(null);
    const [title, setTitle] = useState(chat.title);
    const renaming = action === "rename";

    useLayoutEffect(() => {
        const element = dialog.current;
        element?.showModal();
        if (titleInput.current) {
            titleInput.current.focus();
            titleInput.current.select();
        } else cancelButton.current?.focus();
        return () => element?.close();
    }, []);

    function dismiss() {
        if (busy) return;
        dialog.current?.close();
        onClose();
    }

    return (
        <dialog
            ref={dialog}
            aria-labelledby={id}
            className="fixed m-auto w-[calc(100%-2rem)] max-w-sm rounded-panel border bg-background text-foreground shadow-xl backdrop:bg-primary/35"
            onCancel={(event) => {
                event.preventDefault();
                dismiss();
            }}
        >
            <form
                className="space-y-4 p-4 sm:p-5"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (!busy && (!renaming || title.trim()))
                        onConfirm(title.trim());
                }}
            >
                <h2 id={id} className="font-semibold">
                    {renaming ? "Rename conversation" : "Delete conversation?"}
                </h2>
                {renaming ? (
                    <label className="block space-y-1 text-sm">
                        <span>Conversation title</span>
                        <Input
                            ref={titleInput}
                            value={title}
                            maxLength={255}
                            onChange={(event) => setTitle(event.target.value)}
                        />
                    </label>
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
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={dismiss}
                    >
                        {renaming ? "Cancel" : "Keep chat"}
                    </Button>
                    <Button
                        type="submit"
                        variant={renaming ? "default" : "destructive"}
                        size="sm"
                        disabled={busy || (renaming && !title.trim())}
                    >
                        {renaming ? "Save title" : "Delete permanently"}
                    </Button>
                </div>
            </form>
        </dialog>
    );
}
