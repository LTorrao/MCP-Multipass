(function () {
  "use strict";

  var storageKeys = {
    githubToken: "hosted-user:github-token",
  };

  var elements = {
    githubSignIn: document.getElementById("github-sign-in"),
    githubDevice: document.getElementById("github-device"),
    githubVerificationLink: document.getElementById("github-verification-link"),
    githubUserCode: document.getElementById("github-user-code"),
    githubDeviceStatus: document.getElementById("github-device-status"),
    githubMessage: document.getElementById("github-message"),
    githubProfile: document.getElementById("github-profile"),
    githubLogin: document.getElementById("github-login"),
    githubRepos: document.getElementById("github-repos"),
    papersStatus: document.getElementById("papers-status"),
    papersList: document.getElementById("papers-list"),
    blueskyStatus: document.getElementById("bluesky-status"),
    blueskyList: document.getElementById("bluesky-list"),
    hackernewsStatus: document.getElementById("hackernews-status"),
    hackernewsList: document.getElementById("hackernews-list"),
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
      setGithubButton("signed-in");
      setMessage(elements.githubMessage, "");
    } catch (error) {
      if (error && error.status === 401) {
        sessionStorage.removeItem(storageKeys.githubToken);
        show(elements.githubProfile, false);
        setGithubButton("signed-out");
        setMessage(elements.githubMessage, "GitHub sign-in expired. Sign in again.");
      } else {
        setMessage(elements.githubMessage, "GitHub repositories are unavailable right now. Try again in a moment.");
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

  async function loadHackerNewsStories() {
    elements.hackernewsStatus.textContent = "Loading top stories over MCP...";
    try {
      var data = await api("/api/user/hackernews");
      var stories = data && Array.isArray(data.stories) ? data.stories : [];
      clearChildren(elements.hackernewsList);
      for (var index = 0; index < stories.length; index += 1) {
        var story = stories[index];
        var item = document.createElement("li");
        item.className = "card";
        var heading = document.createElement("div");
        heading.className = "card-title";
        var title = story && typeof story.title === "string" ? story.title : "";
        var url = story && typeof story.url === "string" ? story.url : "";
        if (url.length > 0) {
          heading.appendChild(createLink(url, title));
        } else {
          heading.textContent = title;
        }
        item.appendChild(heading);
        var meta = [];
        if (story && typeof story.points === "number") meta.push(story.points + " points");
        if (story && typeof story.comments === "number") meta.push(story.comments + " comments");
        if (story && typeof story.author === "string" && story.author.length > 0) {
          meta.push("by " + story.author);
        }
        if (meta.length > 0) {
          var metaElement = document.createElement("p");
          metaElement.className = "hint";
          metaElement.textContent = meta.join(" \u00b7 ");
          item.appendChild(metaElement);
        }
        elements.hackernewsList.appendChild(item);
      }
      elements.hackernewsStatus.textContent = stories.length === 0 ? "No stories returned right now." : "";
    } catch (error) {
      elements.hackernewsStatus.textContent = "Hacker News is unavailable right now. Try again in a moment.";
    }
  }

  function setGithubButton(mode) {
    elements.githubSignIn.textContent = mode === "signed-in" ? "Sign out of GitHub" : "Sign in with GitHub";
  }

  function signOut() {
    stopGithubPolling();
    sessionStorage.removeItem(storageKeys.githubToken);
    elements.githubSignIn.disabled = false;
    setGithubButton("signed-out");
    elements.githubUserCode.textContent = "";
    elements.githubDeviceStatus.textContent = "";
    elements.githubLogin.textContent = "";
    clearChildren(elements.githubRepos);
    show(elements.githubDevice, false);
    show(elements.githubProfile, false);
    setMessage(elements.githubMessage, "");
  }

  async function init() {
    elements.githubSignIn.addEventListener("click", function () {
      if (sessionStorage.getItem(storageKeys.githubToken)) {
        signOut();
        return;
      }
      void startGithubSignIn();
    });
    if (sessionStorage.getItem(storageKeys.githubToken)) {
      await loadGithubRepos();
    } else {
      setGithubButton("signed-out");
    }
    await loadPapers();
    await loadBlueskyTrends();
    await loadHackerNewsStories();
  }

  void init();
})();
