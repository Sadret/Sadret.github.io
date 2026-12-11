/*
 * Refreshes versions, download counts and stars from the GitHub API, points the
 * download buttons at the newest .js file and adds new public repositories to
 * "Libraries and smaller projects". Without JavaScript, or when the API is not
 * available, the page shows the values written in index.html.
 */
(() => {
	"use strict";

	const USER = "Sadret";
	const API = "https://api.github.com";
	// Anonymous requests are limited to 60 per hour and visitor, and one page
	// view needs one per plugin plus one, so results are cached for an hour.
	const CACHE_KEY = "sadret-github-stats-v1";
	const CACHE_TTL = 60 * 60 * 1000;
	// Repositories that are never added to the page automatically.
	const HIDDEN = new Set([`${USER}.github.io`.toLowerCase()]);

	const formatFull = new Intl.NumberFormat("en");
	const formatCompact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

	async function getJson(path) {
		const response = await fetch(API + path, { headers: { Accept: "application/vnd.github+json" } });
		if (!response.ok)
			throw new Error(`${path}: ${response.status} ${response.statusText}`);
		return response.json();
	}

	function readCache() {
		try {
			const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
			if (cached && Date.now() - cached.time < CACHE_TTL)
				return cached.data;
		} catch {
			// No storage, or an unreadable entry: fetch again.
		}
		return null;
	}

	function writeCache(data) {
		try {
			localStorage.setItem(CACHE_KEY, JSON.stringify({ time: Date.now(), data }));
		} catch {
			// No storage: the next visit fetches again.
		}
	}

	async function fetchData() {
		const repos = (await getJson(`/users/${USER}/repos?type=owner&per_page=100`)).map(repo => ({
			name: repo.name,
			description: repo.description,
			url: repo.html_url,
			homepage: repo.homepage,
			stars: repo.stargazers_count,
			fork: repo.fork,
			archived: repo.archived,
		}));

		const names = [...document.querySelectorAll("[data-repo][data-releases]")].map(card => card.dataset.repo);
		const results = await Promise.allSettled(names.map(async name => {
			const list = await getJson(`/repos/${USER}/${name}/releases?per_page=100`);
			const latest = list.find(release => !release.draft && !release.prerelease);
			const file = latest?.assets.find(asset => asset.name.endsWith(".js"));
			const downloads = list.reduce(
				(sum, release) => sum + release.assets.reduce((count, asset) => count + asset.download_count, 0), 0);
			return [name, { version: latest?.tag_name ?? null, file: file?.browser_download_url ?? null, downloads }];
		}));

		const releases = Object.fromEntries(results.filter(result => result.status === "fulfilled").map(result => result.value));
		return { data: { repos, releases }, complete: results.every(result => result.status === "fulfilled") };
	}

	function setNumber(element, value, format) {
		element.dataset.value = String(value);
		element.textContent = format.format(value);
	}

	function isWebUrl(value) {
		try {
			return ["http:", "https:"].includes(new URL(value).protocol);
		} catch {
			return false;
		}
	}

	// A card for a public repository that index.html does not list yet.
	function createCard(repo) {
		const card = document.createElement("article");
		card.className = "card card--compact card--plain";
		card.dataset.repo = repo.name;
		card.innerHTML = `
			<div class="card-head">
				<span class="icon" aria-hidden="true"><svg class="ico"><use href="#p-code"/></svg></span>
				<div>
					<h3><a></a></h3>
					<p class="repo"></p>
				</div>
			</div>
			<p class="desc"></p>
			<div class="card-foot">
				<div class="actions">
					<a class="btn" data-source><svg class="ico" aria-hidden="true"><use href="#i-github"/></svg>Source</a>
				</div>
			</div>`;

		const title = card.querySelector("h3 a");
		title.href = repo.url;
		title.textContent = repo.name;
		card.querySelector(".repo").textContent = `github.com/${USER}/${repo.name}`;

		const description = card.querySelector(".desc");
		if (repo.description)
			description.textContent = repo.description;
		else
			description.remove();

		const source = card.querySelector("[data-source]");
		source.href = repo.url;
		source.setAttribute("aria-label", `${repo.name} source code`);

		if (repo.homepage && isWebUrl(repo.homepage)) {
			const website = document.createElement("a");
			website.className = "btn";
			website.href = repo.homepage;
			website.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-external"/></svg>Website';
			source.before(website);
		}
		return card;
	}

	function apply({ repos, releases }) {
		const repoByName = new Map(repos.map(repo => [repo.name.toLowerCase(), repo]));

		for (const card of document.querySelectorAll("[data-repo]")) {
			const repo = repoByName.get(card.dataset.repo.toLowerCase());
			const stars = card.querySelector('[data-stat="stars"]');
			if (repo && stars)
				setNumber(stars, repo.stars, formatFull);

			const release = releases[card.dataset.repo];
			if (!release)
				continue;
			const version = card.querySelector('[data-stat="version"]');
			if (version && release.version)
				version.textContent = release.version.startsWith("v") ? release.version : `v${release.version}`;
			const downloads = card.querySelector('[data-stat="downloads"]');
			if (downloads)
				setNumber(downloads, release.downloads, formatFull);
			const link = card.querySelector("[data-download]");
			if (link && release.file)
				link.href = release.file;
		}

		const own = repos.filter(repo => !repo.fork && !HIDDEN.has(repo.name.toLowerCase()));
		const listed = new Set([...document.querySelectorAll("[data-repo]")].map(card => card.dataset.repo.toLowerCase()));
		const more = document.getElementById("more-projects");
		for (const repo of own)
			if (more && !repo.archived && !listed.has(repo.name.toLowerCase()))
				more.append(createCard(repo));

		const totals = {
			downloads: [...document.querySelectorAll('[data-stat="downloads"]')].reduce((sum, el) => sum + Number(el.dataset.value), 0),
			stars: own.reduce((sum, repo) => sum + repo.stars, 0),
			projects: own.length,
		};
		for (const [name, value] of Object.entries(totals))
			for (const element of document.querySelectorAll(`[data-total="${name}"]`))
				setNumber(element, value, formatCompact);
	}

	// Discord has no public profile links by username, so the button copies the name instead.
	function setUpCopyButtons() {
		for (const button of document.querySelectorAll("[data-copy]")) {
			const label = button.querySelector("[data-copy-label]");
			let timeout;
			button.addEventListener("click", async () => {
				try {
					await navigator.clipboard.writeText(button.dataset.copy);
				} catch {
					return;
				}
				if (!label)
					return;
				label.textContent = "copied!";
				clearTimeout(timeout);
				timeout = setTimeout(() => label.textContent = button.dataset.copy, 1500);
			});
		}
	}

	async function main() {
		setUpCopyButtons();
		const cached = readCache();
		if (cached)
			return apply(cached);
		try {
			const { data, complete } = await fetchData();
			// Only cache complete results, so that a failed request is retried on the next visit.
			if (complete)
				writeCache(data);
			apply(data);
		} catch (error) {
			console.info("GitHub API not available, showing the stored numbers.", error);
		}
	}

	main();
})();
