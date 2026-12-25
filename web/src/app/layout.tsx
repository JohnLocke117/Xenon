import "./globals.css";

import type { Metadata } from "next";
import type { ReactNode } from "react";
import atom from "../../assets/images/atom.png";

export const metadata: Metadata = {
    icons: {
        icon: { url: atom.src, type: "image/png", sizes: "512x512" },
        apple: atom.src,
    },
};

export default function RootLayout({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>{children}</body>
        </html>
    );
}
