import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

function Input({ className, ...props }: ComponentProps<"input">) {
    return (
        <input
            className={cn(
                "h-10 w-full min-w-0 rounded-control border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                className
            )}
            {...props}
        />
    );
}
export { Input };
