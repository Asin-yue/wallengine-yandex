    (function () {
      const canvas = document.getElementById('gl');
      const state = {
        speed: 1.0,
        color1: [0.18, 0.85, 0.72],
        color2: [0.45, 0.36, 0.95],
        stars: true,
        mouseglow: true,
        paused: false,
        mouseX: 0.5,
        mouseY: 0.5,
        targetMouseX: 0.5,
        targetMouseY: 0.5
      };

      function parseWeColor(str) {
        if (typeof str !== 'string') return null;
        const parts = str.trim().split(/\s+/).map(Number);
        if (parts.length >= 3 && parts.every(Number.isFinite)) {
          return [parts[0], parts[1], parts[2]];
        }
        return null;
      }

      window.wallpaperPropertyListener = {
        applyUserProperties(props) {
          if (!props) return;
          if (props.speed && typeof props.speed.value === 'number') {
            state.speed = Math.max(0.05, props.speed.value);
          }
          if (props.color1 && props.color1.value) {
            const c = parseWeColor(props.color1.value);
            if (c) state.color1 = c;
          }
          if (props.color2 && props.color2.value) {
            const c = parseWeColor(props.color2.value);
            if (c) state.color2 = c;
          }
          if (props.stars && typeof props.stars.value === 'boolean') {
            state.stars = props.stars.value;
          }
          if (props.mouseglow && typeof props.mouseglow.value === 'boolean') {
            state.mouseglow = props.mouseglow.value;
          }
        },
        setPaused(isPaused) {
          state.paused = Boolean(isPaused);
        }
      };

      window.addEventListener('pointermove', (e) => {
        if (!state.mouseglow) return;
        state.targetMouseX = e.clientX / Math.max(1, window.innerWidth);
        state.targetMouseY = 1.0 - e.clientY / Math.max(1, window.innerHeight);
      });

      const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
      if (!gl) {
        // Fallback Canvas 2D
        const ctx = canvas.getContext('2d');
        let t = 0;
        let last = performance.now();
        function resize2d() {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.floor(window.innerWidth * dpr);
          canvas.height = Math.floor(window.innerHeight * dpr);
        }
        window.addEventListener('resize', resize2d);
        resize2d();
        function draw2d(now) {
          const dt = Math.min(0.05, (now - last) / 1000);
          last = now;
          if (!state.paused) t += dt * state.speed;
          const w = canvas.width, h = canvas.height;
          const grad = ctx.createLinearGradient(0, 0, w, h);
          grad.addColorStop(0, '#040714');
          grad.addColorStop(0.5, '#0b1437');
          grad.addColorStop(1, '#04091a');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, w, h);
          for (let i = 0; i < 3; i++) {
            ctx.beginPath();
            for (let x = 0; x <= w; x += 24) {
              const y = h * (0.45 + i * 0.1) + Math.sin(x * 0.004 + t + i) * 70;
              if (x === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.lineTo(w, h);
            ctx.lineTo(0, h);
            ctx.closePath();
            ctx.fillStyle = i % 2 === 0 ? 'rgba(45,212,191,0.14)' : 'rgba(129,140,248,0.14)';
            ctx.fill();
          }
          requestAnimationFrame(draw2d);
        }
        requestAnimationFrame(draw2d);
        return;
      }

      const vsSource = `
        attribute vec2 a_pos;
        void main() {
          gl_Position = vec4(a_pos, 0.0, 1.0);
        }
      `;

      const fsSource = `
        precision highp float;
        uniform vec2 u_res;
        uniform float u_time;
        uniform vec2 u_mouse;
        uniform vec3 u_c1;
        uniform vec3 u_c2;
        uniform float u_stars;
        uniform float u_glow;

        float hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 5; i++) {
            v += a * noise(p);
            p = rot * p * 2.02;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec2 uv = gl_FragCoord.xy / u_res.xy;
          vec2 p = (gl_FragCoord.xy - 0.5 * u_res.xy) / u_res.y;
          vec2 m = (u_mouse - 0.5) * vec2(u_res.x / u_res.y, 1.0);

          float t = u_time * 0.16;
          vec2 warp = p + (u_glow > 0.5 ? (m - p) * 0.08 * exp(-length(m - p) * 2.5) : vec2(0.0));

          // Deep night sky gradient
          vec3 col = mix(vec3(0.015, 0.024, 0.065), vec3(0.045, 0.065, 0.16), smoothstep(-0.4, 0.7, p.y));

          // Subtle stars
          if (u_stars > 0.5) {
            vec2 starUv = uv * vec2(u_res.x / u_res.y, 1.0) * 65.0;
            vec2 gv = fract(starUv) - 0.5;
            vec2 id = floor(starUv);
            float rnd = hash(id);
            if (rnd > 0.965) {
              float twinkle = 0.55 + 0.45 * sin(u_time * 2.2 + rnd * 60.0);
              float d = length(gv - (vec2(rnd, fract(rnd * 37.0)) - 0.5) * 0.6);
              col += vec3(0.82, 0.90, 1.0) * smoothstep(0.14, 0.0, d) * twinkle * 0.85;
            }
          }

          // Flowing aurora ribbons
          float n1 = fbm(vec2(warp.x * 1.6 + t, warp.y * 0.9 - t * 0.4));
          float n2 = fbm(vec2(warp.x * 2.3 - t * 0.7, warp.y * 1.4 + n1 * 1.3));
          float ribbon1 = exp(-abs(warp.y + 0.08 - (n1 - 0.5) * 0.55) * 7.5);
          float ribbon2 = exp(-abs(warp.y - 0.14 - (n2 - 0.5) * 0.65) * 6.0);

          col += u_c1 * ribbon1 * (0.65 + 0.6 * n2);
          col += u_c2 * ribbon2 * (0.55 + 0.6 * n1);

          // Interactive cursor glow
          if (u_glow > 0.5) {
            float dist = length(p - m);
            float halo = exp(-dist * 3.8) * 0.24;
            col += mix(u_c1, u_c2, 0.5) * halo;
          }

          // Gentle vignette
          float vig = 1.0 - dot(p * 0.55, p * 0.55);
          col *= clamp(vig, 0.55, 1.0);

          gl_FragColor = vec4(col, 1.0);
        }
      `;

      function compile(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      }

      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSource));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSource));
      gl.linkProgram(prog);
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const posLoc = gl.getAttribLocation(prog, 'a_pos');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      const uRes = gl.getUniformLocation(prog, 'u_res');
      const uTime = gl.getUniformLocation(prog, 'u_time');
      const uMouse = gl.getUniformLocation(prog, 'u_mouse');
      const uC1 = gl.getUniformLocation(prog, 'u_c1');
      const uC2 = gl.getUniformLocation(prog, 'u_c2');
      const uStars = gl.getUniformLocation(prog, 'u_stars');
      const uGlow = gl.getUniformLocation(prog, 'u_glow');

      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
        canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
        gl.viewport(0, 0, canvas.width, canvas.height);
      }
      window.addEventListener('resize', resize);
      resize();

      let elapsed = 0;
      let lastTime = performance.now();
      function frame(now) {
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;

        if (!state.paused) {
          elapsed += dt * state.speed;
          state.mouseX += (state.targetMouseX - state.mouseX) * 0.08;
          state.mouseY += (state.targetMouseY - state.mouseY) * 0.08;

          gl.uniform2f(uRes, canvas.width, canvas.height);
          gl.uniform1f(uTime, elapsed);
          gl.uniform2f(uMouse, state.mouseX, state.mouseY);
          gl.uniform3fv(uC1, state.color1);
          gl.uniform3fv(uC2, state.color2);
          gl.uniform1f(uStars, state.stars ? 1.0 : 0.0);
          gl.uniform1f(uGlow, state.mouseglow ? 1.0 : 0.0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }

        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })();
