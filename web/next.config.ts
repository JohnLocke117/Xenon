import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    /* config options here */
    reactCompiler: true,
    async redirects() {
        return [
            { source: "/login", destination: "/", permanent: false },
            { source: "/signup", destination: "/", permanent: false },
        ];
    },
};

export default nextConfig;
