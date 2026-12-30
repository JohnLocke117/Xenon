import { CompassProvider } from "@johnlocke117/compass-ui";
import "@johnlocke117/compass-ui/fonts.css";
import "@johnlocke117/compass-ui/styles.css";
import "./globals.css";

import type { Metadata } from "next";
import type { ReactNode } from "react";
import atom from "../../assets/images/atom.png";

export const metadata: Metadata = {
    title: "Xenon",
    icons: {
        icon: { url: atom.src, type: "image/png", sizes: "512x512" },
        apple: atom.src,
    },
};

export default function RootLayout({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>
                <CompassProvider
                    defaultMode="system"
                    storageKey="xenon-mode"
                    className="xenon"
                >
                    {children}
                </CompassProvider>
            </body>
        </html>
    );
}
