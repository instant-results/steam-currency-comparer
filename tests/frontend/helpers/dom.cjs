// Minimal DOM contract for rendering tests; no browser or network required.
class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.scrollLeft = 0; this.value = ""; this.checked = false; this.parent = null; this.style = {values:{},setProperty(key,value) {this.values[key]=value;},getPropertyValue(key) {return this.values[key];}}; }
  classList = {
    contains: name => (this.className || "").split(/\s+/).includes(name),
    toggle: (name, force = !this.classList.contains(name)) => {
      const classes = new Set((this.className || "").split(/\s+/).filter(Boolean));
      if (force) classes.add(name); else classes.delete(name);
      this.className = [...classes].join(" ");
      return force;
    },
    add: name => this.classList.toggle(name, true)
  };
  get parentElement() { return this.parent; }
  get firstElementChild() { return this.children[0] || null; }
  closest(selector) { return this.tagName === selector ? this : this.parent?.closest(selector) || null; }
  contains(element) { return this === element || this.children.some(child => child.contains(element)); }
  append(...children) { for (const child of children) this.insertBefore(child, null); }
  prepend(child) { this.insertBefore(child, this.firstElementChild); }
  before(child) { this.parent.insertBefore(child, this); }
  insertBefore(child, target) { child.remove(); const index = target ? this.children.indexOf(target) : this.children.length; this.children.splice(index, 0, child); child.parent = this; this.insertions = (this.insertions || 0) + 1; }
  remove() { if(this.parent) { const list = this.parent.children; list.splice(list.indexOf(this), 1); this.parent = null; } }
  replaceChildren(...children) { for (const child of [...this.children]) child.remove(); this.append(...children); }
  addEventListener(name, handler) { const previous = this.listeners?.[name]; (this.listeners ||= {})[name] = previous ? (...args) => {previous(...args); return handler(...args);} : handler; }
  scrollBy({left}) { this.scrollLeft += left; this.listeners?.scroll?.(); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  querySelector(selector) {
    if (/^\.[\w-]+$/.test(selector)) {
      return this.children.flatMap(descendants).find(child => child.classList.contains(selector.slice(1))) || null;
    }
    return (this.queries ||= {})[selector] ||= new Element("p");
  }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners?.close?.(); }
  dispatchEvent(event) { return this.listeners?.[event.type]?.(event); }
}

const findRemovalButton = row => row.children[0].children[0].children[0].children[1];

const descendants = element => [element, ...element.children.flatMap(descendants)];

const catalogSortButtons = ctx => descendants(ctx.get("creator-columns-head")).filter(element => element.dataset.sort);

const findCatalogRemoveButton = group => group.children[0].children[0].children[0].children[1];

const contentText = el => [el.textContent || "", ...el.children.map(contentText)].join(" ");

module.exports = {
  Element, findRemovalButton, descendants, catalogSortButtons, findCatalogRemoveButton,
  contentText,
};
