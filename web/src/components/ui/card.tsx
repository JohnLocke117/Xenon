import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

function Card({ className, ...props }: ComponentProps<"div">) {
    return (
        <div
            className={cn(
                "rounded-surface border border-border bg-card text-card-foreground",
                className
            )}
            {...props}
        />
    );
}
function CardHeader({ className, ...props }: ComponentProps<"div">) {
    return <div className={cn("space-y-1.5 p-6", className)} {...props} />;
}
function CardTitle({ className, ...props }: ComponentProps<"h2">) {
    return (
        <h2 className={cn("text-base font-semibold", className)} {...props} />
    );
}
function CardDescription({ className, ...props }: ComponentProps<"p">) {
    return (
        <p
            className={cn("text-sm text-muted-foreground", className)}
            {...props}
        />
    );
}
function CardContent({ className, ...props }: ComponentProps<"div">) {
    return <div className={cn("px-6 pb-6", className)} {...props} />;
}
export { Card, CardHeader, CardTitle, CardDescription, CardContent };
