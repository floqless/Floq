// A plain WebView2 child has no Tauri IPC bridge, app protocols or agent tools.
#[cfg(windows)]
mod windows_view {
    use std::cell::RefCell;
    use tauri::Manager;
    use wry::{
        Rect, WebContext, WebView, WebViewBuilder, WebViewExtWindows,
        dpi::{PhysicalPosition, PhysicalSize},
    };

    struct Page {
        owner: String,
        view: WebView,
        _profile: WebContext,
    }
    thread_local! { static PAGE: RefCell<Option<Page>> = const { RefCell::new(None) }; }

    fn allowed(address: &str) -> bool {
        tauri::Url::parse(address).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.host_str()
                    .is_some_and(|h| h != "tauri.localhost" && h != "ipc.localhost")
                && u.username().is_empty()
                && u.password().is_none()
        })
    }

    pub async fn run(
        window: tauri::WebviewWindow,
        owner: String,
        action: String,
        url: Option<String>,
        bounds: Option<[i32; 4]>,
    ) -> Result<String, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let main = window.clone();
        window
            .run_on_main_thread(move || {
                let result = PAGE.with(|cell| -> Result<String, String> {
                    let mut slot = cell.try_borrow_mut().map_err(|_| "Browser busy")?;
                    let address = url.as_deref().unwrap_or("");
                    if matches!(action.as_str(), "open" | "go") && !allowed(address) {
                        return Err("Enter an HTTP or HTTPS address".into());
                    }
                    let rect = || {
                        let [x, y, w, h] = bounds.ok_or("Missing browser bounds")?;
                        if x < 0 || y < 0 || w <= 0 || h <= 0 {
                            return Err("Invalid browser bounds");
                        }
                        Ok(Rect {
                            position: PhysicalPosition::new(x, y).into(),
                            size: PhysicalSize::new(w as u32, h as u32).into(),
                        })
                    };
                    if action == "open" {
                        let dir = main
                            .path()
                            .app_local_data_dir()
                            .map_err(|e| e.to_string())?
                            .join("ChatBrowser");
                        let mut profile = WebContext::new(Some(dir));
                        let view = WebViewBuilder::new_with_web_context(&mut profile)
                            .with_url(address)
                            .with_bounds(rect()?)
                            .with_devtools(false)
                            .with_navigation_handler(|url| allowed(&url))
                            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
                            .with_download_started_handler(|_, _| false)
                            .build_as_child(&main)
                            .map_err(|e| e.to_string())?;
                        *slot = Some(Page {
                            owner,
                            view,
                            _profile: profile,
                        });
                        return Ok(address.to_owned());
                    }
                    let Some(page) = slot.as_ref().filter(|p| p.owner == owner) else {
                        return Ok(String::new());
                    };
                    let view = &page.view;
                    match action.as_str() {
                        "close" => {
                            *slot = None;
                            return Ok(String::new());
                        }
                        "hide" => view.set_visible(false),
                        "resize" => {
                            view.set_bounds(rect()?).map_err(|e| e.to_string())?;
                            view.set_visible(true)
                        }
                        "go" => view.load_url(address),
                        "reload" => view.reload(),
                        "back" | "forward" => {
                            // SAFETY: the live controller is accessed on its owning UI thread.
                            unsafe {
                                let core = view
                                    .controller()
                                    .CoreWebView2()
                                    .map_err(|e| e.to_string())?;
                                if action == "back" {
                                    core.GoBack()
                                } else {
                                    core.GoForward()
                                }
                            }
                            .map_err(|e| e.to_string())?;
                            Ok(())
                        }
                        "address" => Ok(()),
                        _ => return Err("Unknown browser action".into()),
                    }
                    .map_err(|e| e.to_string())?;
                    view.url().map_err(|e| e.to_string())
                });
                let _ = tx.send(result);
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "Browser closed".to_string())?
    }

    pub async fn interact(
        window: tauri::WebviewWindow,
        owner: String,
        args: Vec<String>,
    ) -> Result<String, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let script = format!(
            "({})({})",
            include_str!("chat_page.js"),
            serde_json::to_string(&args).map_err(|e| e.to_string())?
        );
        window
            .run_on_main_thread(move || {
                PAGE.with(|cell| {
                    let Ok(slot) = cell.try_borrow() else { return };
                    let Some(page) = slot.as_ref().filter(|p| p.owner == owner) else {
                        return;
                    };
                    let sender = std::sync::Mutex::new(Some(tx));
                    let _ = page
                        .view
                        .evaluate_script_with_callback(&script, move |raw| {
                            if let Some(tx) = sender.lock().ok().and_then(|mut guard| guard.take())
                            {
                                let _ = tx.send(
                                    serde_json::from_str::<String>(&raw)
                                        .unwrap_or_else(|_| "No page response".into()),
                                );
                            }
                        });
                });
            })
            .map_err(|e| e.to_string())?;
        tokio::time::timeout(std::time::Duration::from_secs(6), rx)
            .await
            .map_err(|_| "Page timeout".to_string())?
            .map_err(|_| "Page closed".to_string())
    }

    #[test]
    fn web_addresses_only() {
        assert!(allowed("https://example.org/"));
        for url in [
            "javascript:alert(1)",
            "file:///C:/",
            "https://tauri.localhost",
            "https://user:pass@example.org",
        ] {
            assert!(!allowed(url));
        }
    }
}

#[tauri::command]
pub async fn chat_browser(
    window: tauri::WebviewWindow,
    owner: String,
    action: String,
    url: Option<String>,
    bounds: Option<[i32; 4]>,
) -> Result<String, String> {
    super::require_main(&window)?;
    #[cfg(windows)]
    if action == "interact" {
        let args: Vec<String> =
            serde_json::from_str(&url.unwrap_or_default()).map_err(|_| "Invalid action")?;
        return windows_view::interact(window, owner, args).await;
    }
    #[cfg(windows)]
    return windows_view::run(window, owner, action, url, bounds).await;
    #[cfg(not(windows))]
    {
        let _ = (owner, action, url, bounds);
        Err("Embedded browsing requires Floq for Windows".into())
    }
}
