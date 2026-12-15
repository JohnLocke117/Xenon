"use client";
import { useEffect } from "react";
import { logout } from "@/app/actions/logout";

export function Activity({
    deadline,
    interval,
}: {
    deadline: number;
    interval: number;
}) {
    useEffect(() => {
        let timer: number,
            trailing: number | undefined,
            last = 0,
            closed = false;
        const channel = new BroadcastChannel("xenon-session");
        function schedule(until: number) {
            window.clearTimeout(timer);
            timer = window.setTimeout(
                () => void check(false),
                Math.max(0, until - Date.now())
            );
        }
        async function check(active: boolean) {
            if (closed) return;
            try {
                const res = await fetch("/api/session", {
                    method: active ? "POST" : "GET",
                    headers: { "X-Xenon-Activity": "1" },
                    cache: "no-store",
                });
                if (closed) return;
                if (res.status === 401) {
                    closed = true;
                    channel.postMessage(0);
                    await logout(true);
                    return;
                }
                if (!res.ok) throw Error("Session check failed");
                const data: { deadline: number } = await res.json();
                if (closed) return;
                schedule(data.deadline);
                if (active) channel.postMessage(data.deadline);
            } catch {
                if (!closed) schedule(Date.now() + interval);
            }
        }
        function activity(event: Event) {
            if (!event.isTrusted || document.hidden || trailing !== undefined)
                return;
            trailing = window.setTimeout(
                () => {
                    trailing = undefined;
                    last = Date.now();
                    void check(true);
                },
                Math.max(0, last + interval - Date.now())
            );
        }
        function manualLogout() {
            channel.postMessage(0);
        }
        const logoutForm = document.getElementById("logout");
        logoutForm?.addEventListener("submit", manualLogout);
        function visible() {
            if (!document.hidden) void check(false);
        }
        channel.onmessage = ({ data }) => {
            if (data === 0) window.location.replace("/login?expired=1");
            else schedule(data);
        };
        const events = [
            "keydown",
            "pointerdown",
            "pointermove",
            "scroll",
            "touchstart",
        ];
        events.forEach((name) =>
            window.addEventListener(name, activity, {
                passive: true,
                capture: true,
            })
        );
        document.addEventListener("visibilitychange", visible);
        schedule(deadline);
        return () => {
            closed = true;
            logoutForm?.removeEventListener("submit", manualLogout);
            channel.close();
            window.clearTimeout(timer);
            window.clearTimeout(trailing);
            events.forEach((name) =>
                window.removeEventListener(name, activity, true)
            );
            document.removeEventListener("visibilitychange", visible);
        };
    }, [deadline, interval]);
    return null;
}
