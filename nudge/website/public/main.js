// Small touches: fit the hero scene, mobile menu, the active nav link while scrolling, and the year.
document.documentElement.classList.add("js")

// The hero scene is laid out for 560px. When its column is narrower, shrink it to fit exactly.
const scene = document.querySelector(".scene")
const SCENE_WIDTH = 560
const phone = matchMedia("(max-width: 560px)") // phones get their own layout in CSS
function fitScene() {
  scene.style.width = ""
  scene.style.zoom = ""
  const room = scene.clientWidth
  if (!phone.matches && room < SCENE_WIDTH) {
    scene.style.width = SCENE_WIDTH + "px"
    scene.style.zoom = String(room / SCENE_WIDTH)
  }
}
fitScene()
addEventListener("resize", fitScene)

// Frosted nav bar once the page has scrolled.
const nav = document.querySelector(".nav")
const onScroll = () => nav.classList.toggle("scrolled", scrollY > 8)
onScroll()
addEventListener("scroll", onScroll, { passive: true })

const toggle = document.getElementById("nav-toggle")
const links = document.getElementById("nav-links")

toggle.addEventListener("click", () => {
  const open = links.classList.toggle("open")
  toggle.setAttribute("aria-expanded", String(open))
})
links.addEventListener("click", (e) => {
  if (e.target.closest("a")) {
    links.classList.remove("open")
    toggle.setAttribute("aria-expanded", "false")
  }
})

// Highlight the section you're looking at.
const navItems = [...links.querySelectorAll("a")]
const sections = navItems
  .map((a) => document.querySelector(a.getAttribute("href")))
  .filter(Boolean)
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const id = `#${entry.target.id}`
      for (const a of navItems) a.classList.toggle("active", a.getAttribute("href") === id)
    }
  },
  { rootMargin: "-45% 0px -50% 0px" }
)
for (const s of sections) observer.observe(s)

document.getElementById("year").textContent = new Date().getFullYear()
