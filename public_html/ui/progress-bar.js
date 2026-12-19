const progressbarhtml = /*html*/`
<style type="text/css">
:host {
    position: fixed;
    top:0;
	bottom: 0;
	left: 0;
	right: 0;
    font-family: monospace;
    margin: auto;
    z-index: 1000;
    background-color: rgba(100, 100, 100, 0.5);
}

.progress-border {
    position: fixed;
    top:0;
	bottom: 0;
	left: 0;
	right: 0;
  	
    margin: auto;

    border: green solid 1px;
    height: 50px;
    width: 100%;
}

.progress-text {
    position: absolute;
    color: white;
    text-align: center;
    width: 100%;
    height: 100%;
    font-size: 22px;
}

.progress-fill {
    background-color: rgba(0,255,0, 0.7);
    height: 50px;    
    animation-name: indeterminate;
    animation-duration: 2s;
    animation-iteration-count: infinite;
}
@keyframes indeterminate {
    0% { margin-left: 0%; width: 10%;}
    25% { width: 20%; }
    50% { margin-left: 90%; width: 10%; }
    75% { width: 20%; }
    100% { margin-left: 0%; width: 10%; }
}

.buttons {
    width: 100%;
    text-align: center;
}

#stopbutton {
    display: none;
    font-family: monospace;
    font-sizes: 22px;
    background-color: black;
    color: white;
}
</style>
<div id="main-progress-bar" class="progress-border">
<div class="progress-text">50%</div>
<div class="progress-fill" style="width:20%"></div>
<div class="buttons"><button id="stopbutton">Stop</button></div>
</div>
`;

let progressbar;
customElements.define('progress-bar', class ProgressBar extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.shadowRoot.innerHTML = progressbarhtml;
        this.stopButton = this.shadowRoot.getElementById('stopbutton');

        this.stopButton.addEventListener('click', () =>  {
            this.stopButtonClicked = true;
        });
    }

    setValue(val, extratext, allowStop = false) {
        if (val == 'indeterminate') {
            // Text, never markup: callers pass token names, account names and
            // server error messages, none of them ours to trust.
            const line = document.createElement('div');
            line.style.marginTop = '10px';
            line.textContent = extratext ?? '';
            this.shadowRoot.querySelector('.progress-text').replaceChildren(line);
            this.shadowRoot.querySelector('.progress-fill').style.width = `10%`;
            this.shadowRoot.querySelector('.progress-fill').style.animationName = 'indeterminate';
        } else {
            this.shadowRoot.querySelector('.progress-fill').style.animationName = 'none';
            const text = this.shadowRoot.querySelector('.progress-text');
            text.replaceChildren(`${(val * 100).toFixed(0)}%`);
            if (extratext) text.append(document.createElement('br'), String(extratext));
            this.shadowRoot.querySelector('.progress-fill').style.width = `${(val * 100).toFixed(2)}%`;
        }
        if (allowStop) {
            this.stopButton.style.display = 'block';
        } else {
            this.stopButton.style.display = 'none';
        }
    }
});

let progressListener = null;

/**
 * Progress goes to `listener(value, text)` instead of the bar over the page,
 * for a view that shows it itself. Pass null to give it back to the bar.
 */
export function redirectProgress(listener) {
    progressListener = null;
    setProgressbarValue(null);
    progressListener = listener;
}

export function setProgressbarValue(val, extratext, allowStop) {
    if (progressListener) {
        progressListener(val, extratext);
        return { stopButtonClicked: undefined };
    }
    if (val !== null) {
        if (!progressbar) {
            progressbar = document.createElement('progress-bar');
            document.documentElement.appendChild(progressbar);
        }
        progressbar.setValue(val, extratext, allowStop);
    } else if (progressbar) {
        progressbar.remove();
        progressbar = null;
    }
    return { stopButtonClicked: progressbar?.stopButtonClicked };
}

export function isProgressBarVisible() {
    return progressbar ? true : false;
}