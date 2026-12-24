const analyticsDisabled =
  location.hostname !== "bigai.xin" ||
  navigator.doNotTrack === "1" ||
  navigator.globalPrivacyControl === true ||
  window.globalPrivacyControl === true;
const visitorStorageKey = "shengzhang.site-visitor";

function getVisitorId() {
  try {
    const existing = window.localStorage.getItem(visitorStorageKey);
    if (existing) return existing;
    const created =
      typeof window.crypto?.randomUUID === "function"
        ? window.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    window.localStorage.setItem(visitorStorageKey, created);
    return created;
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

function trackSiteEvent(name) {
  if (analyticsDisabled) return;
  try {
    void fetch("/v1/analytics/events", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      keepalive: true,
      body: JSON.stringify({
        anonymousId: getVisitorId(),
        events: [
          {
            name,
            occurredAt: new Date().toISOString(),
            properties: {
              platform: "web",
              appVersion: "website",
              source: "official_site",
            },
          },
        ],
      }),
    }).catch(() => undefined);
  } catch {
    // Analytics must never block the site or download.
  }
}

const header = document.querySelector("[data-header]");
const menuButton = document.querySelector("[data-menu-button]");
const navigation = document.querySelector("[data-nav]");

function updateHeader() {
  header?.classList.toggle("is-scrolled", window.scrollY > 18);
}

updateHeader();
window.addEventListener("scroll", updateHeader, { passive: true });

function closeMenu() {
  if (!menuButton || !navigation) return;
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.setAttribute("aria-label", "打开导航");
  navigation.classList.remove("is-open");
}

menuButton?.addEventListener("click", () => {
  const willOpen = menuButton.getAttribute("aria-expanded") !== "true";
  menuButton.setAttribute("aria-expanded", String(willOpen));
  menuButton.setAttribute("aria-label", willOpen ? "关闭导航" : "打开导航");
  navigation?.classList.toggle("is-open", willOpen);
});

navigation?.addEventListener("click", (event) => {
  if (event.target instanceof HTMLAnchorElement) closeMenu();
});

trackSiteEvent("site_viewed");
document.querySelectorAll("a[download]").forEach((link) => {
  link.addEventListener("click", () => trackSiteEvent("download_started"));
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMenu();
});

const paper = document.getElementById('paper');
const first = paper.innerHTML;
const demos = [
  first,
  '<p class="caption">搜索 · 上月 / 打车 / 支出</p><p class="said">“上个月打车，<br>一共花了多少钱？”</p><div class="wave"></div>' +
  '<div class="lines"><div><span>去火车站</span><span>− ¥38.20</span></div><div><span>雨天回家</span><span>− ¥26.60</span></div><div><span>去公司</span><span>− ¥21.80</span></div></div>' +
  '<div class="sum"><span>匹配 3 笔</span><b>¥86.60</b></div>',
  '<p class="caption">核对语音 · 暂未入账</p><p class="said">“早餐十二元，<br>地铁三元。”</p><div class="wave"></div>' +
  '<div class="lines"><div><span>早餐</span><span>听到「十二元」</span></div><div><span>整理结果</span><span>¥120.00 ？</span></div><div><span>地铁</span><span>− ¥3.00</span></div></div>' +
  '<div class="sum"><span>请核对金额</span><button class="textLink" id="correct">填入 ¥12.00</button></div>',
];
const demoTabs = document.querySelectorAll('[data-page]');
function show(index) {
  paper.innerHTML = demos[index];
  document.getElementById('page').textContent = '0' + (index + 1);
  demoTabs.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.page) === index)));
  const wave = paper.querySelector('.wave');
  wave.setAttribute('aria-hidden','true');
  for (let i = 0; i < 60; i++) {
    const bar = document.createElement('i');
    bar.style.height = 4 + Math.round(28 * Math.abs(Math.cos(i * 1.73) * Math.sin(i * .34 + index))) + 'px';
    wave.append(bar);
  }
  document.getElementById('correct')?.addEventListener('click', () => {
    paper.querySelector('.caption').textContent = '金额已修正 · 演示完成';
    paper.querySelector('.lines').innerHTML = '<div><span>早餐</span><span>− ¥12.00</span></div><div><span>地铁</span><span>− ¥3.00</span></div><div><span>虚构账单，不会保存</span></div>';
    paper.querySelector('.sum').innerHTML = '<span>核对后合计</span><b>¥15.00</b>';
  });
}
show(0);
demoTabs.forEach(button => button.addEventListener('click', () => show(Number(button.dataset.page))));
document.querySelector('[data-try]').addEventListener('click', () => show(1));
const steps = document.querySelectorAll('[data-screen]');
steps.forEach(button => button.addEventListener('click', () => {
  const img = document.getElementById('screen');
  img.alt = button.querySelector('strong').textContent + '界面示例';
  img.src = './assets/screens/' + button.dataset.screen + '.png';
  steps.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
}));
