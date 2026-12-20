(function () {
  "use strict";

  var storageKeys = {
    githubToken: "hosted-user:github-token",
    stackOverflowToken: "hosted-user:stackoverflow-token",
    stackOverflowAuth: "hosted-user:so-auth",
  };

  var elements = {
    signOut: document.getElementById("sign-out"),
    githubSignIn: document.getElementById("github-sign-in"),
    githubDevice: document.getElementById("github-device"),
    githubVerificationLink: document.getElementById("github-verification-link"),
    githubUserCode: document.getElementById("github-user-code"),
    githubDeviceStatus: document.getElementById("github-device-status"),
    githubMessage: document.getElementById("github-message"),
    githubProfile: document.getElementById("github-profile"),
    githubLogin: document.getElementById("github-login"),
    githubRepos: document.getElementById("github-repos"),
    stackOverflowSignIn: document.getElementById("stackoverflow-sign-in"),
    stackOverflowMessage: document.getElementById("stackoverflow-message"),
    stackOverflowSearch: document.getElementById("stackoverflow-search"),
    stackOverflowSearchForm: document.getElementById("stackoverflow-search-form"),
    stackOverflowQuery: document.getElementById("stackoverflow-query"),
    stackOverflowSearchStatus: document.getElementById("stackoverflow-search-status"),
    stackOverflowResults: document.getElementById("stackoverflow-results"),
    papersStatus: document.getElementById("papers-status"),
    papersList: document.getElementById("papers-list"),
    blueskyStatus: document.getElementById("bluesky-status"),
    blueskyList: document.getElementById("bluesky-list"),
  };

  async function api(path, options) {
    var opts = options || {};
    var headers = new Headers(opts.headers || {});
    var init = { method: opts.method || "GET", headers: headers };
    if (opts.body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(opts.body);
    }
    if (opts.bearer !== undefined) {
      headers.set("authorization", "Bearer " + opts.bearer);
    }
    var response = await fetch(path, init);
    var text = await response.text();
    var body = null;
    try {
      body = text.length > 0 ? JSON.parse(text) : null;
    } catch (error) {
      body = { error: text };
    }
    if (!response.ok) {
      var failure = new Error((body && body.error) || "HTTP " + response.status);
      failure.status = response.status;
      failure.body = body;
      throw failure;
    }
    return body;
  }

  function show(element, visible) {
    element.classList.toggle("hidden", !visible);
  }

  function setMessage(element, text) {
    element.textContent = text;
  }

  function clearChildren(element) {
    while (element.firstChild) element.removeChild(element.firstChild);
  }

  function safeHref(href) {
    try {
      var parsed = new URL(href);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
    } catch {
      // Fall through to the inert default.
    }
    return "#";
  }

  function createLink(href, text) {
    var anchor = document.createElement("a");
    anchor.setAttribute("href", safeHref(href));
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
    anchor.textContent = text;
    return anchor;
  }

  var githubPollTimer = null;
  var githubPollToken = 0;

  function stopGithubPolling() {
    githubPollToken += 1;
    if (githubPollTimer !== null) {
      clearTimeout(githubPollTimer);
      githubPollTimer = null;
    }
  }

  async function pollGithubDevice(deviceCode, intervalSeconds, token) {
    if (token !== githubPollToken) return;
    var result;
    try {
      result = await api("/api/user/github/device/poll", {
        method: "POST",
        body: { device_code: deviceCode, interval: intervalSeconds },
      });
    } catch (error) {
      if (token !== githubPollToken) return;
      elements.githubSignIn.disabled = false;
      elements.githubDeviceStatus.textContent = "";
      setMessage(elements.githubMessage, "GitHub sign-in failed. Try again in a moment.");
      return;
    }
    if (token !== githubPollToken) return;
    if (result && result.status === "pending") {
      var nextInterval =
        typeof result.intervalSeconds === "number" && result.intervalSeconds > 0
          ? result.intervalSeconds
          : intervalSeconds;
      githubPollTimer = setTimeout(function () {
        void pollGithubDevice(deviceCode, nextInterval, token);
      }, nextInterval * 1000);
      return;
    }
    if (result && result.status === "success" && typeof result.access_token === "string" && result.access_token.length > 0) {
      sessionStorage.setItem(storageKeys.githubToken, result.access_token);
      show(elements.githubDevice, false);
      elements.githubDeviceStatus.textContent = "";
      elements.githubSignIn.disabled = false;
      await loadGithubRepos();
      return;
    }
    elements.githubSignIn.disabled = false;
    elements.githubDeviceStatus.textContent = "";
    if (result && result.status === "expired") {
      setMessage(elements.githubMessage, "The GitHub code expired. Start again.");
    } else if (result && result.status === "denied") {
      setMessage(elements.githubMessage, "GitHub sign-in was denied.");
    } else {
      setMessage(elements.githubMessage, "GitHub sign-in failed. Try again in a moment.");
    }
  }

  async function startGithubSignIn() {
    stopGithubPolling();
    setMessage(elements.githubMessage, "");
    show(elements.githubDevice, false);
    show(elements.githubProfile, false);
    elements.githubSignIn.disabled = true;
    try {
      var flow = await api("/api/user/github/device/start", { method: "POST" });
      var userCode = flow && typeof flow.user_code === "string" ? flow.user_code : "";
      var verificationUri =
        flow && typeof flow.verification_uri === "string" && flow.verification_uri.length > 0
          ? flow.verification_uri
          : "https://github.com/login/device";
      var deviceCode = flow && typeof flow.device_code === "string" ? flow.device_code : "";
      if (userCode.length === 0 || deviceCode.length === 0) {
        throw new Error("invalid_device_flow_response");
      }
      elements.githubUserCode.textContent = userCode;
      elements.githubVerificationLink.setAttribute("href", safeHref(verificationUri));
      elements.githubDeviceStatus.textContent = "Waiting for authorization...";
      show(elements.githubDevice, true);
      var interval = typeof flow.interval === "number" && flow.interval > 0 ? flow.interval : 5;
      var token = githubPollToken;
      githubPollTimer = setTimeout(function () {
        void pollGithubDevice(deviceCode, interval, token);
      }, interval * 1000);
    } catch (error) {
      elements.githubSignIn.disabled = false;
      setMessage(elements.githubMessage, "GitHub sign-in is unavailable right now. Try again in a moment.");
    }
  }

  async function loadGithubRepos() {
    var token = sessionStorage.getItem(storageKeys.githubToken);
    if (typeof token !== "string" || token.length === 0) {
      show(elements.githubProfile, false);
      return;
    }
    try {
      var data = await api("/api/user/github/repos", { bearer: token });
      elements.githubLogin.textContent = data && typeof data.login === "string" ? data.login : "";
      clearChildren(elements.githubRepos);
      var repositories = data && Array.isArray(data.repositories) ? data.repositories : [];
      for (var index = 0; index < repositories.length; index += 1) {
        var repo = repositories[index];
        var item = document.createElement("li");
        item.className = "card";
        var heading = document.createElement("div");
        heading.className = "card-title";
        var name = repo && typeof repo.name === "string" ? repo.name : "";
        var url = repo && typeof repo.url === "string" ? repo.url : "";
        if (url.length > 0) {
          heading.appendChild(createLink(url, name));
        } else {
          heading.textContent = name;
        }
        item.appendChild(heading);
        if (repo && typeof repo.description === "string" && repo.description.length > 0) {
          var description = document.createElement("p");
          description.textContent = repo.description;
          item.appendChild(description);
        }
        var meta = [];
        if (repo && typeof repo.stars === "number") meta.push(repo.stars + " stars");
        if (repo && typeof repo.pushedAt === "string" && repo.pushedAt.length > 0) {
          meta.push("updated " + repo.pushedAt);
        }
        if (meta.length > 0) {
          var metaElement = document.createElement("p");
          metaElement.className = "hint";
          metaElement.textContent = meta.join(" · ");
          item.appendChild(metaElement);
        }
        elements.githubRepos.appendChild(item);
      }
      show(elements.githubProfile, true);
      setMessage(elements.githubMessage, "");
    } catch (error) {
      if (error && error.status === 401) {
        sessionStorage.removeItem(storageKeys.githubToken);
        show(elements.githubProfile, false);
        setMessage(elements.githubMessage, "GitHub sign-in expired. Sign in again.");
      } else {
        setMessage(elements.githubMessage, "GitHub repositories are unavailable right now. Try again in a moment.");
      }
    }
  }

  async function startStackOverflowSignIn() {
    setMessage(elements.stackOverflowMessage, "");
    elements.stackOverflowSignIn.disabled = true;
    try {
      var started = await api("/api/user/stackoverflow/signin/start", { method: "POST" });
      if (
        !started ||
        typeof started.authorizationUrl !== "string" ||
        started.authorizationUrl.length === 0 ||
        typeof started.state !== "string" ||
        started.state.length === 0 ||
        typeof started.codeVerifier !== "string" ||
        started.codeVerifier.length === 0
      ) {
        throw new Error("invalid_signin_response");
      }
      sessionStorage.setItem(
        storageKeys.stackOverflowAuth,
        JSON.stringify({
          state: started.state,
          codeVerifier: started.codeVerifier,
          redirectUri:
            typeof started.redirectUri === "string" && started.redirectUri.length > 0
              ? started.redirectUri
              : location.origin + "/user.html",
        }),
      );
      location.assign(started.authorizationUrl);
    } catch (error) {
      elements.stackOverflowSignIn.disabled = false;
      setMessage(elements.stackOverflowMessage, "Stack Overflow sign-in is unavailable right now.");
    }
  }

  async function completeStackOverflowCallback() {
    var params = new URLSearchParams(location.search);
    var code = params.get("code");
    var state = params.get("state");
    var error = params.get("error");
    if (code === null && state === null && error === null) return;
    history.replaceState(null, "", location.pathname + location.hash);
    var storedRaw = sessionStorage.getItem(storageKeys.stackOverflowAuth);
    sessionStorage.removeItem(storageKeys.stackOverflowAuth);
    if (error !== null) {
      setMessage(elements.stackOverflowMessage, "Stack Overflow sign-in was cancelled or denied.");
      return;
    }
    var stored = null;
    try {
      stored = storedRaw === null ? null : JSON.parse(storedRaw);
    } catch (parseError) {
      stored = null;
    }
    if (
      code === null ||
      code.length === 0 ||
      state === null ||
      state.length === 0 ||
      stored === null ||
      typeof stored.state !== "string" ||
      typeof stored.codeVerifier !== "string" ||
      stored.state !== state
    ) {
      setMessage(elements.stackOverflowMessage, "Stack Overflow sign-in could not be verified. Start again.");
      return;
    }
    var redirectUri =
      typeof stored.redirectUri === "string" && stored.redirectUri.length > 0
        ? stored.redirectUri
        : location.origin + "/user.html";
    try {
      var tokens = await api("/api/user/stackoverflow/token", {
        method: "POST",
        body: {
          code: code,
          state: state,
          code_verifier: stored.codeVerifier,
          redirect_uri: redirectUri,
        },
      });
      if (!tokens || typeof tokens.access_token !== "string" || tokens.access_token.length === 0) {
        throw new Error("invalid_token_response");
      }
      sessionStorage.setItem(storageKeys.stackOverflowToken, tokens.access_token);
      setMessage(elements.stackOverflowMessage, "Signed in to Stack Overflow.");
    } catch (callbackError) {
      if (callbackError && callbackError.status === 401) {
        setMessage(elements.stackOverflowMessage, "Stack Overflow sign-in was rejected. Start again.");
      } else {
        setMessage(
          elements.stackOverflowMessage,
          "Stack Overflow sign-in is unavailable right now. Try again in a moment.",
        );
      }
    }
  }

  function refreshStackOverflowUi() {
    var token = sessionStorage.getItem(storageKeys.stackOverflowToken);
    var signedIn = typeof token === "string" && token.length > 0;
    show(elements.stackOverflowSearch, signedIn);
    show(elements.stackOverflowSignIn, !signedIn);
  }

  async function searchStackOverflow(event) {
    event.preventDefault();
    var query = elements.stackOverflowQuery.value.trim();
    if (query.length === 0) return;
    var token = sessionStorage.getItem(storageKeys.stackOverflowToken);
    if (typeof token !== "string" || token.length === 0) {
      refreshStackOverflowUi();
      return;
    }
    elements.stackOverflowSearchStatus.textContent = "Searching...";
    clearChildren(elements.stackOverflowResults);
    try {
      var data = await api("/api/user/stackoverflow/search", {
        method: "POST",
        bearer: token,
        body: { query: query },
      });
      var posts = data && Array.isArray(data.posts) ? data.posts : [];
      for (var index = 0; index < posts.length; index += 1) {
        var post = posts[index];
        var item = document.createElement("li");
        item.className = "card";
        var heading = document.createElement("div");
        heading.className = "card-title";
        var title = post && typeof post.title === "string" ? post.title : "";
        var url = post && typeof post.url === "string" ? post.url : "";
        if (url.length > 0) {
          heading.appendChild(createLink(url, title));
        } else {
          heading.textContent = title;
        }
        item.appendChild(heading);
        if (post && typeof post.activityAt === "string" && post.activityAt.length > 0) {
          var activity = document.createElement("p");
          activity.className = "hint";
          activity.textContent = "Activity: " + post.activityAt;
          item.appendChild(activity);
        }
        if (post && typeof post.summary === "string" && post.summary.length > 0) {
          var summary = document.createElement("p");
          summary.textContent = post.summary;
          item.appendChild(summary);
        }
        elements.stackOverflowResults.appendChild(item);
      }
      elements.stackOverflowSearchStatus.textContent =
        posts.length === 0 ? "No results." : posts.length + " result(s).";
    } catch (error) {
      if (error && error.status === 401) {
        sessionStorage.removeItem(storageKeys.stackOverflowToken);
        refreshStackOverflowUi();
        setMessage(elements.stackOverflowMessage, "Stack Overflow sign-in expired. Sign in again.");
      } else {
        elements.stackOverflowSearchStatus.textContent =
          "Search is unavailable right now. Try again in a moment.";
      }
    }
  }

  async function loadPapers() {
    elements.papersStatus.textContent = "Loading top papers over MCP…";
    try {
      var data = await api("/api/user/papers");
      var papers = data && Array.isArray(data.papers) ? data.papers : [];
      clearChildren(elements.papersList);
      for (var index = 0; index < papers.length; index += 1) {
        var paper = papers[index];
        var item = document.createElement("li");
        item.className = "card";
        var heading = document.createElement("div");
        heading.className = "card-title";
        var title = paper && typeof paper.title === "string" ? paper.title : "";
        var url = paper && typeof paper.url === "string" ? paper.url : "";
        if (url.length > 0) {
          heading.appendChild(createLink(url, title));
        } else {
          heading.textContent = title;
        }
        item.appendChild(heading);
        if (paper && typeof paper.summary === "string" && paper.summary.length > 0) {
          var summary = document.createElement("p");
          summary.textContent = paper.summary;
          item.appendChild(summary);
        }
        elements.papersList.appendChild(item);
      }
      elements.papersStatus.textContent = papers.length === 0 ? "No papers returned right now." : "";
    } catch (error) {
      elements.papersStatus.textContent = "Top papers are unavailable right now. Try again in a moment.";
    }
  }

  async function loadBlueskyTrends() {
    elements.blueskyStatus.textContent = "Loading trending topics over MCP…";
    try {
      var data = await api("/api/user/bluesky");
      var trends = data && Array.isArray(data.trends) ? data.trends : [];
      clearChildren(elements.blueskyList);
      for (var index = 0; index < trends.length; index += 1) {
        var trend = trends[index];
        var item = document.createElement("li");
        item.className = "card";
        var heading = document.createElement("div");
        heading.className = "card-title";
        var title = trend && typeof trend.title === "string" ? trend.title : "";
        var link = trend && typeof trend.link === "string" ? trend.link : "";
        if (link.length > 0) {
          heading.appendChild(createLink(link, title));
        } else {
          heading.textContent = title;
        }
        item.appendChild(heading);
        if (trend && typeof trend.postCount === "number") {
          var meta = document.createElement("p");
          meta.className = "hint";
          meta.textContent = trend.postCount + " posts";
          item.appendChild(meta);
        }
        elements.blueskyList.appendChild(item);
      }
      elements.blueskyStatus.textContent = trends.length === 0 ? "No trends returned right now." : "";
    } catch (error) {
      elements.blueskyStatus.textContent = "Trending topics are unavailable right now. Try again in a moment.";
    }
  }

  function signOut() {
    stopGithubPolling();
    sessionStorage.removeItem(storageKeys.githubToken);
    sessionStorage.removeItem(storageKeys.stackOverflowToken);
    sessionStorage.removeItem(storageKeys.stackOverflowAuth);
    elements.githubSignIn.disabled = false;
    elements.stackOverflowSignIn.disabled = false;
    elements.githubUserCode.textContent = "";
    elements.githubDeviceStatus.textContent = "";
    elements.githubLogin.textContent = "";
    elements.stackOverflowSearchStatus.textContent = "";
    elements.stackOverflowQuery.value = "";
    clearChildren(elements.githubRepos);
    clearChildren(elements.stackOverflowResults);
    show(elements.githubDevice, false);
    show(elements.githubProfile, false);
    refreshStackOverflowUi();
    setMessage(elements.githubMessage, "");
    setMessage(elements.stackOverflowMessage, "");
  }

  async function init() {
    elements.githubSignIn.addEventListener("click", function () {
      void startGithubSignIn();
    });
    elements.stackOverflowSignIn.addEventListener("click", function () {
      void startStackOverflowSignIn();
    });
    elements.stackOverflowSearchForm.addEventListener("submit", function (event) {
      void searchStackOverflow(event);
    });
    elements.signOut.addEventListener("click", signOut);
    await completeStackOverflowCallback();
    refreshStackOverflowUi();
    if (sessionStorage.getItem(storageKeys.githubToken)) {
      await loadGithubRepos();
    }
    await loadPapers();
    await loadBlueskyTrends();
  }

  void init();
})();
