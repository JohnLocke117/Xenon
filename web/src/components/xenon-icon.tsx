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
    return (
        <Image
            src={atom}
            alt=""
            width={size}
            height={size}
            unoptimized
            className={cn("shrink-0 object-contain", className)}
        />
    );
}
