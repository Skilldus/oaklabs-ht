import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, setShared, shared, theme } from "herdr";
import type { Context, FocusHandle, NativeElement } from "gpui-kit";
import { AGENT_ICONS_KEY } from "./model.js";

const RED = "#D71937";
const SEAM = "#A60D2C";
const CREAM = "#FFF6EE";

export class AppSettings {
  private readonly focus: FocusHandle;

  constructor(cx: Context) {
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  private close() {
    const overlay = (props() as { overlay?: string } | null)?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  private toggle(cx: Context) {
    setShared(AGENT_ICONS_KEY, shared(AGENT_ICONS_KEY) === "sprites" ? "portraits" : "sprites");
    cx.notify();
  }

  render(cx: Context): NativeElement {
    const t = theme();
    const portraits = shared(AGENT_ICONS_KEY) !== "sprites";
    return v_flex().id("oaklabs-app-settings").track_focus(this.focus).size_full().rounded(20).overflow_hidden()
      .border_b(5).border_color(SEAM).bg(t.surface).text_color(t.foreground).font_family("Nunito")
      .on_key_down((event, context) => {
        if (event.key === "escape") this.close();
        else if (event.key === "enter" || event.key === "space" || event.key === " ") this.toggle(context);
        else return;
        context.stop_propagation();
      })
      .child(h_flex().h(62).flex_none().px(20).items_center().justify_between().rounded_t(20).bg(RED).border_b(4).border_color(SEAM).text_color(CREAM)
        .child(div().font_family("Baloo 2").font_weight(800).text_size(22).child("Paramètres Mewltiplex"))
        .child(div().id("oaklabs-settings-close").size(34).rounded(11).bg(SEAM).flex().items_center().justify_center()
          .cursor_pointer().tooltip("Fermer les paramètres")
          .on_click(() => this.close()).child(svg("mods/pane/close.svg").size(14))))
      .child(v_flex().px(20).pt(16).pb(14).gap(10)
        .child(div().text_size(12).font_weight(800).text_color(t.muted).child("Apparence"))
        .child(h_flex().id("oaklabs-agent-icons-toggle").h(68).px(16).gap(14).items_center()
          .rounded(16).bg("#FFD8AD").border_b(4).border_color("#E9A766")
          .cursor_pointer().on_click((_event, context) => this.toggle(context))
          .tooltip("Icônes des agents : choisir entre portraits PMD et sprites animés")
          .child(v_flex().flex_1().gap(2)
            .child(div().font_family("Baloo 2").font_weight(800).text_size(17).text_color("#14161D").child("Icônes des agents"))
            .child(div().text_size(12).font_semibold().text_color("#5A3A1F").child(portraits ? "Portraits Pokémon Mystery Dungeon" : "Sprites animés")))
          .child(h_flex().w(50).h(28).px(3).flex_none().items_center()
            .rounded_full().bg(portraits ? RED : "#DBC8BA").border_b(3).border_color(portraits ? SEAM : "#B8A99C")
            .when(portraits, el => el.child(div().w(22)))
            .child(div().size(22).rounded_full().bg("#FFFFFF"))))
        .child(div().text_size(12).font_semibold().text_color(t.muted)
          .child("Ce choix s’applique à la liste des agents dans la barre latérale.")));
  }
}
