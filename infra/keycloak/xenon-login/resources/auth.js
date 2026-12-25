{
  const wallpaper = document.createElement("link");
  wallpaper.rel = "preload";
  wallpaper.as = "image";
  wallpaper.setAttribute("fetchpriority", "high");
  wallpaper.href = new URL(
    "../images/login-dash.jpg",
    document.currentScript.src,
  );
  document.head.append(wallpaper);

  const formReady = document.createElement("link");
  formReady.rel = "expect";
  formReady.href = "#xenon-auth-ready";
  formReady.setAttribute("blocking", "render");
  document.head.append(formReady);

  // Keep the server-rendered link available in the footer if JavaScript is off.
  const headerLink = new MutationObserver(() => {
    const header = document.getElementById("kc-header");
    const home = document.querySelector(".xenon-auth-home-link");
    if (!header || !home) return;
    header.append(home);
    headerLink.disconnect();
  });
  headerLink.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  document.addEventListener("DOMContentLoaded", () => headerLink.disconnect(), {
    once: true,
  });
}

document.addEventListener("DOMContentLoaded", () => {
  const login = document.getElementById("kc-form-login");
  const form = login ?? document.getElementById("kc-register-form");
  const submit = form?.querySelector('[type="submit"]');
  if (!form || !submit) return;

  // Keycloak still validates submitted values against the realm configuration.
  if (login) {
    form.querySelectorAll("#username, #password").forEach((field) => {
      field.required = true;
    });
  } else {
    for (const group of form.querySelectorAll(".pf-v5-c-form__group")) {
      const field = group.querySelector("input:not([type=hidden])");
      if (field && group.querySelector(".pf-v5-c-form__label-required"))
        field.required = true;
    }
    form.querySelector("#email")?.setAttribute("inputmode", "email");
  }
  form.noValidate = false;

  const query = new URL(location.href).searchParams;
  if (
    login &&
    query.get("max_age") === "0" &&
    query.get("prompt") === "login"
  ) {
    const message = document.createElement("p");
    message.className = "xenon-auth-message";
    message.setAttribute("role", "status");
    message.textContent = "Your session ended. Log in again to continue.";
    form.before(message);
  }

  const status = document.createElement("p");
  status.className = "xenon-auth-progress";
  status.setAttribute("role", "status");
  form.after(status);

  form.addEventListener("submit", (event) => {
    if (event.defaultPrevented) return;
    if (form.getAttribute("aria-busy") === "true") {
      event.preventDefault();
      return;
    }
    form.setAttribute("aria-busy", "true");
    submit.disabled = true;
    status.textContent = login ? "Logging in…" : "Creating your account…";
  });

  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    form.removeAttribute("aria-busy");
    submit.disabled = false;
    status.textContent = "";
  });
});
