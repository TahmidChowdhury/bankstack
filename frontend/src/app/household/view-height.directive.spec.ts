import { ElementRef, SimpleChange } from '@angular/core';
import { vi } from 'vitest';
import { ViewHeightDirective } from './view-height.directive';

describe('tab height transition', () => {
  function setup(reduced = false) {
    const shell = document.createElement('div');
    const cancel = vi.fn();
    const animate = vi.fn(
      (
        _frames: Keyframe[] | PropertyIndexedKeyframes | null,
        _options?: number | KeyframeAnimationOptions,
      ) => ({ cancel }) as unknown as Animation,
    );
    shell.animate = animate;
    const bounds = vi.spyOn(shell, 'getBoundingClientRect');
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
    return { directive: new ViewHeightDirective(new ElementRef(shell)), bounds, animate, cancel };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('animates from the rendered height and retargets interrupted switches', () => {
    const { directive, bounds, animate, cancel } = setup();
    bounds.mockReturnValue({ height: 900 } as DOMRect);
    directive.ngOnChanges({ appViewHeight: new SimpleChange('overview', 'history', false) });
    bounds.mockReturnValue({ height: 400 } as DOMRect);
    directive.ngAfterViewChecked();
    expect(animate.mock.calls[0][0]).toEqual([
      { height: '900px', overflow: 'clip' },
      { height: '400px', overflow: 'clip' },
    ]);
    bounds.mockReturnValue({ height: 650 } as DOMRect);
    directive.ngOnChanges({ appViewHeight: new SimpleChange('history', 'details', false) });
    bounds.mockReturnValue({ height: 1200 } as DOMRect);
    directive.ngAfterViewChecked();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[1][0]).toEqual([
      { height: '650px', overflow: 'clip' },
      { height: '1200px', overflow: 'clip' },
    ]);
    directive.ngOnDestroy();
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('leaves initial layout and reduced-motion switches at natural height', () => {
    const { directive, bounds, animate } = setup(true);
    directive.ngOnChanges({ appViewHeight: new SimpleChange(undefined, 'overview', true) });
    directive.ngAfterViewChecked();
    expect(bounds).not.toHaveBeenCalled();
    bounds
      .mockReturnValueOnce({ height: 900 } as DOMRect)
      .mockReturnValue({ height: 400 } as DOMRect);
    directive.ngOnChanges({ appViewHeight: new SimpleChange('overview', 'history', false) });
    directive.ngAfterViewChecked();
    expect(animate).not.toHaveBeenCalled();
  });
});
