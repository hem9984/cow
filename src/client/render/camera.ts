export class Camera {
  x = 0; // world coordinate at screen centre
  y = 0;
  zoom = 1;
  minZoom = 0.25;
  maxZoom = 5;
  width = 1;
  height = 1;
  worldW = 1;
  worldH = 1;

  toScreen(wx: number, wy: number): [number, number] {
    return [(wx - this.x) * this.zoom + this.width / 2, (wy - this.y) * this.zoom + this.height / 2];
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.width / 2) / this.zoom + this.x, (sy - this.height / 2) / this.zoom + this.y];
  }

  fit(w: number, h: number): void {
    this.worldW = w;
    this.worldH = h;
    this.zoom = Math.min(this.width / w, this.height / h) * 0.98;
    this.minZoom = Math.min(this.zoom, 0.25);
    this.x = w / 2;
    this.y = h / 2;
  }

  zoomAt(sx: number, sy: number, factor: number): void {
    const [wx, wy] = this.toWorld(sx, sy);
    this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    const [nx, ny] = this.toWorld(sx, sy);
    this.x += wx - nx;
    this.y += wy - ny;
    this.clamp();
  }

  pan(dxScreen: number, dyScreen: number): void {
    this.x -= dxScreen / this.zoom;
    this.y -= dyScreen / this.zoom;
    this.clamp();
  }

  centerOn(wx: number, wy: number): void {
    this.x = wx;
    this.y = wy;
    this.clamp();
  }

  clamp(): void {
    this.x = Math.max(0, Math.min(this.worldW, this.x));
    this.y = Math.max(0, Math.min(this.worldH, this.y));
  }
}
