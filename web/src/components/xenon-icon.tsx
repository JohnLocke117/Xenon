"use client";
import { useCompass } from "@johnlocke117/compass-ui";
import lightAtom from "../../assets/images/atom-light.png";
import Image from "next/image";
import atom from "../../assets/images/atom.png";
import { cn } from "@/lib/utils";

export function XenonIcon({
    size = 32,
    className,
}: {
    size?: number;
    className?: string;
}) {
    const { resolvedMode } = useCompass();
    return (
        <Image
            src={resolvedMode === "dark" ? lightAtom : atom}
            alt=""
            width={size}
            height={size}
            unoptimized
            className={cn("shrink-0 object-contain", className)}
        />
    );
}
