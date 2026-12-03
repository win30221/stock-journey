function numberStepperStep(input) {
  if (input.step !== 'any' && Number(input.step) > 0) return Number(input.step);
  if (input.id==='transactionPrice') return .01;
  return 1;
}
export function addNumberSteppers(scope=document) {
  scope.querySelectorAll('input[type="number"]').forEach(input=>{
    if (input.closest('.number-stepper')) return;
    const fieldLabel = input.labels?.[0];
    const directText = Array.from(fieldLabel?.childNodes || []).filter(node => node.nodeType === 3).map(node => node.textContent).join(' ').trim();
    const label = input.getAttribute('aria-label') || directText || fieldLabel?.querySelector?.('b, span')?.textContent?.trim() || '數值';
    input.setAttribute('aria-label', label);
    const wrapper=document.createElement('span');
    wrapper.className='number-stepper';
    input.before(wrapper);
    const decrease=document.createElement('button');
    decrease.type='button';decrease.className='number-stepper-button';decrease.dataset.numberStepDirection='-1';decrease.setAttribute('aria-label',`減少${label}`);decrease.textContent='−';
    const increase=document.createElement('button');
    increase.type='button';increase.className='number-stepper-button';increase.dataset.numberStepDirection='1';increase.setAttribute('aria-label',`增加${label}`);increase.textContent='＋';
    // Keep the input first so its surrounding <label> focuses the field, not the decrease button.
    wrapper.append(input,decrease,increase);
    decrease.disabled = increase.disabled = input.disabled;
    let repeatDelayTimer=null,repeatTimer=null,activeButton=null,activePointerId=null,activeValueChanged=false;
    const changeValue=(button,commit=false)=>{
      if (input.disabled) return false;
      const step=numberStepperStep(input),min=input.min==='' ? -Number.MAX_SAFE_INTEGER : Number(input.min),max=input.max==='' ? Number.MAX_SAFE_INTEGER : Number(input.max),current=Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0;
      const next=Math.max(min,Math.min(max,current+step*Number(button.dataset.numberStepDirection)));
      if (next===current) return false;
      input.value=String(Math.round(next*1000000)/1000000);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      if (commit) input.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    };
    const finishPointerStep=()=>{
      if (!activeButton) return;
      const button=activeButton,shouldCommit=activeValueChanged;
      clearTimeout(repeatDelayTimer);clearInterval(repeatTimer);
      repeatDelayTimer=null;repeatTimer=null;activeButton=null;activePointerId=null;activeValueChanged=false;
      delete button.dataset.repeating;
      if (shouldCommit) input.dispatchEvent(new Event('change',{bubbles:true}));
    };
    wrapper.addEventListener('pointerdown',event=>{
      const button=event.target.closest('[data-number-step-direction]');
      if (!button || input.disabled || event.button!==0 || activeButton) return;
      event.preventDefault();button.focus();
      activeButton=button;activePointerId=event.pointerId;activeValueChanged=changeValue(button);
      if (!activeValueChanged) { finishPointerStep(); return; }
      button.setPointerCapture?.(event.pointerId);
      repeatDelayTimer=setTimeout(()=>{
        if (!activeButton) return;
        button.dataset.repeating='true';
        repeatTimer=setInterval(()=>{
          if (!activeButton || !changeValue(button)) finishPointerStep();
          else activeValueChanged=true;
        },75);
      },350);
    });
    wrapper.addEventListener('pointerup',event=>{if(event.pointerId===activePointerId)finishPointerStep();});
    wrapper.addEventListener('pointercancel',event=>{if(event.pointerId===activePointerId)finishPointerStep();});
    wrapper.addEventListener('lostpointercapture',event=>{if(event.pointerId===activePointerId)finishPointerStep();});
    wrapper.addEventListener('pointermove',event=>{
      if (event.pointerId!==activePointerId || !activeButton) return;
      const rect=activeButton.getBoundingClientRect();
      if (event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) finishPointerStep();
    });
    wrapper.addEventListener('click',event=>{
      const button=event.target.closest('[data-number-step-direction]');
      // Physical mouse/touch clicks were already handled by pointerdown. A detail of 0
      // identifies keyboard, assistive-technology, and programmatic activation.
      if (!button || input.disabled || event.detail!==0) return;
      changeValue(button,true);
    });
  });
}
