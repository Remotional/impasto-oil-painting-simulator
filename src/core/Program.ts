/** GLSL 程序封装：编译 / 链接 / uniform 缓存与类型化设置 */

export type UniformValue = number | boolean | number[] | Float32Array;

export class Program {
  readonly gl: WebGL2RenderingContext;
  readonly handle: WebGLProgram;
  readonly name: string;
  private readonly locs = new Map<string, WebGLUniformLocation | null>();

  constructor(gl: WebGL2RenderingContext, vert: string, frag: string, name = 'program') {
    this.gl = gl;
    this.name = name;
    const vs = compile(gl, gl.VERTEX_SHADER, vert, name + '.vert');
    const fs = compile(gl, gl.FRAGMENT_SHADER, frag, name + '.frag');
    const p = gl.createProgram();
    if (!p) throw new Error('createProgram 失败');
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p);
      gl.deleteProgram(p);
      throw new Error(`链接程序失败 [${name}]: ${log}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.handle = p;

    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      if (!info) continue;
      const base = info.name.replace(/\[0\]$/, '');
      this.locs.set(base, gl.getUniformLocation(p, info.name));
      this.locs.set(info.name, gl.getUniformLocation(p, info.name));
    }
  }

  use(): this {
    this.gl.useProgram(this.handle);
    return this;
  }

  loc(name: string): WebGLUniformLocation | null {
    return this.locs.has(name) ? this.locs.get(name)! : null;
  }

  /** 依据值的形态自动分派 uniform1f / 2f / 3f / 4f / 1i */
  set(name: string, value: UniformValue): this {
    const l = this.loc(name);
    if (l === null) return this;
    const gl = this.gl;
    if (typeof value === 'boolean') {
      gl.uniform1i(l, value ? 1 : 0);
    } else if (typeof value === 'number') {
      // 整数 uniform 由调用方用 setInt 显式指定
      gl.uniform1f(l, value);
    } else if (value.length === 2) {
      gl.uniform2f(l, value[0], value[1]);
    } else if (value.length === 3) {
      gl.uniform3f(l, value[0], value[1], value[2]);
    } else if (value.length === 4) {
      gl.uniform4f(l, value[0], value[1], value[2], value[3]);
    } else if (value.length === 9) {
      gl.uniformMatrix3fv(l, false, value as Float32Array);
    } else if (value.length === 16) {
      gl.uniformMatrix4fv(l, false, value as Float32Array);
    }
    return this;
  }

  setInt(name: string, value: number): this {
    const l = this.loc(name);
    if (l !== null) this.gl.uniform1i(l, value);
    return this;
  }

  /** 绑定纹理到指定单元 */
  tex(name: string, unit: number, texture: WebGLTexture): this {
    const l = this.loc(name);
    const gl = this.gl;
    if (l !== null) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(l, unit);
    }
    return this;
  }

  dispose(): void {
    this.gl.deleteProgram(this.handle);
  }
}

function compile(gl: WebGL2RenderingContext, type: number, src: string, label: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('createShader 失败');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || '';
    gl.deleteShader(sh);
    throw new Error(`编译着色器失败 [${label}]:\n${log}\n${numberLines(src, log)}`);
  }
  return sh;
}

/** 从 infoLog 里抓出行号，打印上下文，方便定位 GLSL 错误 */
function numberLines(src: string, log: string): string {
  const m = /:(\d+):/.exec(log);
  if (!m) return '';
  const line = parseInt(m[1], 10);
  const lines = src.split('\n');
  const from = Math.max(0, line - 4);
  const to = Math.min(lines.length, line + 3);
  return lines
    .slice(from, to)
    .map((l, i) => `${String(from + i + 1).padStart(4, ' ')}${from + i + 1 === line ? ' >' : '  '} | ${l}`)
    .join('\n');
}
