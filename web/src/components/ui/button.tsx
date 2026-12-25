import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
    "inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
    {
        variants: {
            variant: {
                default:
                    "bg-primary text-primary-foreground hover:bg-primary/90",
                outline: "border border-border bg-transparent hover:bg-accent",
                ghost: "hover:bg-accent",
                selection:
                    "rounded-full hover:bg-accent aria-current:bg-accent aria-current:font-semibold aria-expanded:bg-accent",
                destructive:
                    "bg-destructive text-white hover:bg-destructive/90",
            },
            size: {
                default: "h-10 px-4",
                sm: "h-9 px-3",
                icon: "size-11 shrink-0 p-0",
            },
        },
        defaultVariants: { variant: "default", size: "default" },
    }
);

function Button({
    className,
    variant,
    size,
    asChild = false,
    ...props
}: ComponentProps<"button"> &
    VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
    const Component = asChild ? Slot : "button";
    return (
        <Component
            className={cn(buttonVariants({ variant, size, className }))}
            {...props}
        />
    );
}

export { Button, buttonVariants };
